-- RPC to compute account detail page aggregates (totals by state, PR batch summary,
-- and consumed batch refs) directly in Postgres instead of paging 30k+ rows to Next.js.
-- Uses SECURITY DEFINER with an explicit operator check once up front so RLS is not
-- re-evaluated per row across 30k+ transactions.

CREATE OR REPLACE FUNCTION public.get_recon_account_summary(
  p_account_id uuid,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_operator() THEN
    RAISE EXCEPTION 'Unauthorized';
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
