-- Security hardening migration:
-- C1: Guard SECURITY DEFINER recon RPCs (recon_wipe_auto_links, recon_bulk_update_states) + REVOKE PUBLIC/anon
-- H1: Prevent privilege escalation in user_roles RLS policy (users:manage -> admin)
-- H2: Guard get_portfolio_last_payment_map with portfolio:view + REVOKE PUBLIC/anon
-- M1: Enforce recon:view on get_recon_account_summary and recon_ach_batch_lines

-- ---------------------------------------------------------------------------
-- C1: recon_wipe_auto_links & recon_bulk_update_states
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recon_wipe_auto_links(
  p_account_id uuid,
  p_since_date date DEFAULT NULL
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  deleted_count int;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND NOT public.has_permission('recon:write') THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_since_date IS NOT NULL THEN
    DELETE FROM public.recon_links
    WHERE match_strategy IN ('auto_batch_link', 'auto_fifo_name_amount')
      AND pr_txn_id IN (
        SELECT id FROM public.recon_transactions
        WHERE account_id = p_account_id AND posted_at >= p_since_date
      );
  ELSE
    DELETE FROM public.recon_links
    WHERE match_strategy IN ('auto_batch_link', 'auto_fifo_name_amount')
      AND pr_txn_id IN (
        SELECT id FROM public.recon_transactions
        WHERE account_id = p_account_id
      );
  END IF;

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.recon_bulk_update_states(
  p_txn_ids uuid[],
  p_state public.recon_transactions_state_enum
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  updated_count int;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND NOT public.has_permission('recon:write') THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  UPDATE public.recon_transactions
  SET state = p_state
  WHERE id = ANY(p_txn_ids);

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count;
END;
$$;

REVOKE ALL ON FUNCTION public.recon_wipe_auto_links(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recon_wipe_auto_links(uuid, date) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.recon_bulk_update_states(uuid[], public.recon_transactions_state_enum) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recon_bulk_update_states(uuid[], public.recon_transactions_state_enum) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- H2: get_portfolio_last_payment_map
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_portfolio_last_payment_map(p_snapshot_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
SET statement_timeout = '60s'
AS $$
DECLARE
  v_entity_id uuid;
  v_snapshot_date date;
  v_source_files jsonb;
  v_rep_snapshot_id uuid;
  v_result jsonb;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND NOT public.has_permission('portfolio:view') THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT entity_id, snapshot_date, source_files
  INTO v_entity_id, v_snapshot_date, v_source_files
  FROM public.portfolio_snapshots
  WHERE id = p_snapshot_id;

  IF v_entity_id IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;

  IF v_source_files IS NOT NULL
     AND jsonb_typeof(v_source_files->'lastRealPaymentMap') = 'object' THEN
    RETURN v_source_files->'lastRealPaymentMap';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.portfolio_loan_repayments
    WHERE snapshot_id = p_snapshot_id
    LIMIT 1
  ) THEN
    v_rep_snapshot_id := p_snapshot_id;
  ELSE
    SELECT s.id
    INTO v_rep_snapshot_id
    FROM public.portfolio_snapshots s
    WHERE s.entity_id = v_entity_id
      AND s.status = 'completed'
      AND EXISTS (
        SELECT 1 FROM public.portfolio_loan_repayments r
        WHERE r.snapshot_id = s.id
        LIMIT 1
      )
    ORDER BY
      (s.snapshot_date >= v_snapshot_date) DESC,
      ABS(s.snapshot_date - v_snapshot_date) ASC,
      s.snapshot_date DESC
    LIMIT 1;
  END IF;

  IF v_rep_snapshot_id IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_object_agg(source_loan_id, last_d),
    '{}'::jsonb
  )
  INTO v_result
  FROM (
    SELECT source_loan_id, MAX(collection_date)::text AS last_d
    FROM public.portfolio_loan_repayments
    WHERE snapshot_id = v_rep_snapshot_id
      AND is_real = true
      AND collection_date <= v_snapshot_date
    GROUP BY source_loan_id
  ) agg;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.get_portfolio_last_payment_map(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_portfolio_last_payment_map(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- M1: get_recon_account_summary & recon_ach_batch_lines PBAC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_recon_account_summary(
  p_account_id uuid,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND NOT public.has_permission('recon:view') THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH state_totals AS (
      SELECT
        state::text AS state,
        COUNT(*)::int AS cnt,
        COALESCE(SUM(credit_minor), 0)::text AS total_minor
      FROM public.recon_transactions
      WHERE account_id = p_account_id
        AND kind = 'loan_inflow'
        AND (p_from IS NULL OR posted_at >= p_from)
        AND (p_to IS NULL OR posted_at <= p_to)
      GROUP BY state
    ),
    pr_batches AS (
      SELECT
        rail_native_ref AS ref,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE state = 'rejected')::int AS rejected,
        COUNT(*) FILTER (WHERE state = 'confirmed')::int AS confirmed,
        COUNT(*) FILTER (WHERE state = 'pending')::int AS pending,
        COALESCE(SUM(credit_minor) FILTER (WHERE state = 'pending'), 0)::text AS pending_amount_minor,
        MIN(posted_at)::text AS earliest_posted_at
      FROM public.recon_transactions
      WHERE account_id = p_account_id
        AND code = 'PR'
        AND rail_native_ref IS NOT NULL
      GROUP BY rail_native_ref
    ),
    consumed_refs AS (
      SELECT DISTINCT t.rail_native_ref AS ref
      FROM public.recon_transactions t
      JOIN public.recon_links l ON l.pr_txn_id = t.id
      WHERE t.account_id = p_account_id
        AND t.code = 'PR'
        AND t.rail_native_ref IS NOT NULL
        AND l.match_strategy = 'auto_batch_link'
    )
    SELECT jsonb_build_object(
      'totals_by_state', COALESCE((
        SELECT jsonb_object_agg(state, jsonb_build_object('count', cnt, 'minor', total_minor))
        FROM state_totals
      ), '{}'::jsonb),
      'pr_batches', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'ref', ref,
            'total', total,
            'rejected', rejected,
            'confirmed', confirmed,
            'pending', pending,
            'pending_amount_minor', pending_amount_minor,
            'earliest_posted_at', earliest_posted_at
          )
        )
        FROM pr_batches
      ), '[]'::jsonb),
      'consumed_batch_refs', COALESCE((SELECT jsonb_agg(ref) FROM consumed_refs), '[]'::jsonb)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_recon_account_summary(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recon_account_summary(uuid, date, date) TO authenticated, service_role;

DROP POLICY IF EXISTS recon_ach_batch_lines_select_operators ON public.recon_ach_batch_lines;
CREATE POLICY recon_ach_batch_lines_select_operators
ON public.recon_ach_batch_lines FOR SELECT TO authenticated
USING (public.has_permission('recon:view'));

-- ---------------------------------------------------------------------------
-- H1: Prevent privilege escalation in user_roles RLS
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_assign_role(p_role_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT
    public.has_permission('roles:manage')
    OR (
      public.has_permission('users:manage')
      AND NOT EXISTS (
        SELECT 1
        FROM public.role_permissions rp
        WHERE rp.role_id = p_role_id
          AND NOT public.has_permission(rp.permission_key)
      )
    );
$$;

REVOKE ALL ON FUNCTION public.can_assign_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_assign_role(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS user_roles_write_managers ON public.user_roles;
CREATE POLICY user_roles_write_managers
ON public.user_roles FOR ALL TO authenticated
USING (
  public.has_permission('roles:manage')
  OR (
    public.has_permission('users:manage')
    AND user_id <> auth.uid()
    AND public.can_assign_role(role_id)
  )
)
WITH CHECK (
  public.has_permission('roles:manage')
  OR (
    public.has_permission('users:manage')
    AND user_id <> auth.uid()
    AND public.can_assign_role(role_id)
  )
);
