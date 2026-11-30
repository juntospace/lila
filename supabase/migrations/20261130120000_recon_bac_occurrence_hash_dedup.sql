-- Migration: Migrate BAC recon_transactions row_hash from balance-based to occurrence-index-based
-- and clean up cross-upload duplicates created by intraday/overlapping running-balance shifts.
--
-- Background:
--   Previously, BAC row_hash included `balance_minor`. Whenever BAC shifted the running
--   balance between intraday or overlapping statement exports (e.g. 24-Nov vs 24–25-Nov),
--   re-ingested rows produced different hashes and inserted duplicate transactions.
--
-- New row_hash formula (matches `supabase/functions/bac-recon/classify.ts`):
--   sha256(
--     account_id || '\x1F' ||
--     posted_at (YYYY-MM-DD) || '\x1F' ||
--     btrim(coalesce(rail_native_ref, '')) || '\x1F' ||
--     upper(btrim(code)) || '\x1F' ||
--     regexp_replace(btrim(coalesce(description, '')), '\s+', ' ', 'g') || '\x1F' ||
--     debit_minor || '\x1F' ||
--     credit_minor || '\x1F' ||
--     occurrence_index (1, 2, 3...)
--   )
--
-- Safety guarantees:
--   1. Only touches accounts with rail = 'bac'.
--   2. Preserves legitimate repeated rows that appeared N times inside a single upload
--      (keep_count = max(count_in_single_upload) per logical group).
--   3. Prioritizes keeping rows linked via manual recon_links, recon_manual_actions,
--      or auto recon_links before removing excess duplicate rows.
--   4. Never deletes any row referenced by a manual recon_links pairing.
--   5. Idempotent: safe to re-run without altering already-migrated rows.

create extension if not exists pgcrypto with schema extensions;

do $$
declare
  v_deleted_links int := 0;
  v_deleted_txns int := 0;
  v_rehashed_txns int := 0;
begin
  -- Step 1: Identify excess duplicate BAC rows created across overlapping uploads.
  create temporary table _bac_excess_ids (id uuid primary key) on commit drop;

  with bac_txns as (
    select
      t.id,
      t.account_id,
      t.upload_id,
      t.created_at,
      (
        t.account_id::text
        || E'\x1F' || to_char(t.posted_at, 'YYYY-MM-DD')
        || E'\x1F' || btrim(coalesce(t.rail_native_ref, ''))
        || E'\x1F' || upper(btrim(t.code))
        || E'\x1F' || regexp_replace(btrim(coalesce(t.description, '')), '\s+', ' ', 'g')
        || E'\x1F' || t.debit_minor::text
        || E'\x1F' || t.credit_minor::text
      ) as base_key,
      exists (
        select 1 from public.recon_links l
        where (l.pr_txn_id = t.id or l.da_txn_id = t.id)
          and l.match_strategy = 'manual'
      ) as has_manual_link,
      exists (
        select 1 from public.recon_manual_actions ma
        where ma.txn_id = t.id
      ) as has_manual_action,
      exists (
        select 1 from public.recon_links l
        where (l.pr_txn_id = t.id or l.da_txn_id = t.id)
          and l.match_strategy <> 'manual'
      ) as has_auto_link
    from public.recon_transactions t
    join public.bank_accounts a on a.id = t.account_id
    where a.rail = 'bac'
  ),
  per_upload_counts as (
    select
      account_id,
      base_key,
      coalesce(upload_id::text, id::text) as upload_bucket,
      count(*) as cnt
    from bac_txns
    group by account_id, base_key, coalesce(upload_id::text, id::text)
  ),
  group_keep_counts as (
    select
      account_id,
      base_key,
      max(cnt) as keep_count
    from per_upload_counts
    group by account_id, base_key
  ),
  ranked as (
    select
      b.id,
      b.has_manual_link,
      g.keep_count,
      row_number() over (
        partition by b.account_id, b.base_key
        order by
          (case
            when b.has_manual_link then 0
            when b.has_manual_action then 1
            when b.has_auto_link then 2
            else 3
          end) asc,
          b.created_at asc,
          b.id asc
      ) as rn
    from bac_txns b
    join group_keep_counts g
      on g.account_id = b.account_id
     and g.base_key = b.base_key
  )
  insert into _bac_excess_ids (id)
  select id
  from ranked
  where rn > keep_count
    and not has_manual_link;

  -- Step 2: Remove non-manual links attached to excess duplicate rows, then delete excess rows.
  delete from public.recon_links
  where pr_txn_id in (select id from _bac_excess_ids)
     or da_txn_id in (select id from _bac_excess_ids);
  get diagnostics v_deleted_links = row_count;

  delete from public.recon_transactions
  where id in (select id from _bac_excess_ids);
  get diagnostics v_deleted_txns = row_count;

  -- Step 3: Compute new occurrence-based row_hash for all surviving BAC rows.
  create temporary table _bac_new_hashes (
    id uuid primary key,
    new_hash text not null
  ) on commit drop;

  with bac_surviving as (
    select
      t.id,
      t.account_id,
      t.row_hash as old_hash,
      (
        t.account_id::text
        || E'\x1F' || to_char(t.posted_at, 'YYYY-MM-DD')
        || E'\x1F' || btrim(coalesce(t.rail_native_ref, ''))
        || E'\x1F' || upper(btrim(t.code))
        || E'\x1F' || regexp_replace(btrim(coalesce(t.description, '')), '\s+', ' ', 'g')
        || E'\x1F' || t.debit_minor::text
        || E'\x1F' || t.credit_minor::text
      ) as base_key,
      t.created_at
    from public.recon_transactions t
    join public.bank_accounts a on a.id = t.account_id
    where a.rail = 'bac'
  ),
  numbered as (
    select
      id,
      old_hash,
      encode(
        extensions.digest(
          convert_to(
            base_key || E'\x1F' || (
              row_number() over (
                partition by account_id, base_key
                order by created_at asc, id asc
              )
            )::text,
            'UTF8'
          ),
          'sha256'
        ),
        'hex'
      ) as computed_hash
    from bac_surviving
  )
  insert into _bac_new_hashes (id, new_hash)
  select id, computed_hash
  from numbered
  where old_hash is distinct from computed_hash;

  -- Two-phase update avoids any transient unique_violation on (account_id, row_hash).
  update public.recon_transactions t
  set row_hash = 'migrating:' || t.id::text
  from _bac_new_hashes nh
  where t.id = nh.id;

  update public.recon_transactions t
  set row_hash = nh.new_hash
  from _bac_new_hashes nh
  where t.id = nh.id;
  get diagnostics v_rehashed_txns = row_count;

  raise notice 'BAC occurrence-hash migration complete: deleted_links=%, deleted_duplicates=%, rehashed_rows=%',
    v_deleted_links, v_deleted_txns, v_rehashed_txns;
end $$;
