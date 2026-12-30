-- Migration: 20261230150000_portfolio_board_history_summary_rpc.sql
-- Description: Adds compact get_board_history_summary RPC so loadBoardDataset does not
-- transfer 138k+ historical rows (12+ MB) on every cold cache build.
-- Reduces payload ~15x (~780 KB) and executes inside Postgres with explicit PBAC check.

CREATE OR REPLACE FUNCTION public.get_board_history_summary(
  p_entity_id uuid,
  p_snapshot_id uuid,
  p_asof date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '60s'
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT public.has_permission('portfolio:view') THEN
    RAISE EXCEPTION 'Insufficient permission: portfolio:view required'
      USING ERRCODE = '42501';
  END IF;

  WITH hist_rows AS (
    SELECT
      snapshot_date,
      source_loan_id,
      segment_idx,
      bucket_idx,
      balance,
      dpd
    FROM public.portfolio_loans
    WHERE entity_id = p_entity_id
      AND is_open = true
      AND snapshot_date <= p_asof
  ),
  curr_loans AS (
    SELECT
      source_loan_id,
      segment_idx,
      tg,
      tc,
      gc,
      mr
    FROM public.portfolio_loans
    WHERE snapshot_id = p_snapshot_id
      AND entity_id = p_entity_id
  ),
  hist_ids AS (
    SELECT
      source_loan_id,
      row_number() OVER (ORDER BY length(source_loan_id), source_loan_id) AS pos
    FROM (SELECT DISTINCT source_loan_id FROM hist_rows) d
  ),
  hist_dates AS (
    SELECT DISTINCT snapshot_date
    FROM hist_rows
  ),
  hist_only AS (
    SELECT DISTINCT ON (h.source_loan_id)
      h.source_loan_id,
      h.segment_idx,
      h.bucket_idx,
      h.balance,
      h.dpd
    FROM hist_rows h
    LEFT JOIN curr_loans c ON c.source_loan_id = h.source_loan_id
    WHERE c.source_loan_id IS NULL
    ORDER BY h.source_loan_id, h.snapshot_date DESC
  ),
  snaps AS (
    SELECT
      d.snapshot_date::text AS sd,
      string_agg(COALESCE(h.bucket_idx::text, '.'), '' ORDER BY ids.pos) AS vec
    FROM hist_dates d
    CROSS JOIN hist_ids ids
    LEFT JOIN hist_rows h
      ON h.snapshot_date = d.snapshot_date
     AND h.source_loan_id = ids.source_loan_id
    GROUP BY d.snapshot_date
  ),
  delinq_agg AS (
    SELECT
      h.snapshot_date::text AS sd,
      COALESCE(c.segment_idx, ho.segment_idx, 2) AS seg_idx,
      COALESCE(NULLIF(c.tg, ''), 'Sin dato') AS tg,
      COALESCE(NULLIF(c.tc, ''), 'Sin dato') AS tc,
      COALESCE(NULLIF(c.gc, ''), 'Sin dato') AS gc,
      COALESCE(NULLIF(c.mr, ''), 'Sin dato') AS mr,
      round(COALESCE(SUM(CASE WHEN h.bucket_idx >= 2 THEN h.balance ELSE 0 END), 0)::numeric, 2) AS d30,
      round(COALESCE(SUM(CASE WHEN h.bucket_idx >= 4 THEN h.balance ELSE 0 END), 0)::numeric, 2) AS d90,
      round(COALESCE(SUM(h.balance), 0)::numeric, 2) AS tot
    FROM hist_rows h
    LEFT JOIN curr_loans c ON c.source_loan_id = h.source_loan_id
    LEFT JOIN hist_only ho ON ho.source_loan_id = h.source_loan_id
    GROUP BY
      h.snapshot_date,
      COALESCE(c.segment_idx, ho.segment_idx, 2),
      COALESCE(NULLIF(c.tg, ''), 'Sin dato'),
      COALESCE(NULLIF(c.tc, ''), 'Sin dato'),
      COALESCE(NULLIF(c.gc, ''), 'Sin dato'),
      COALESCE(NULLIF(c.mr, ''), 'Sin dato')
  )
  SELECT jsonb_build_object(
    'hist_loan_ids',
    (SELECT COALESCE(jsonb_agg(source_loan_id ORDER BY pos), '[]'::jsonb) FROM hist_ids),
    'hist_only_loans',
    (
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'source_loan_id', source_loan_id,
            'segment_idx', segment_idx,
            'bucket_idx', bucket_idx,
            'balance', balance,
            'dpd', dpd
          )
        ),
        '[]'::jsonb
      )
      FROM hist_only
    ),
    'snapshots',
    (SELECT COALESCE(jsonb_object_agg(sd, vec ORDER BY sd), '{}'::jsonb) FROM snaps),
    'delinq',
    (
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_array(sd, seg_idx, tg, tc, gc, mr, d30, d90, tot)
          ORDER BY sd, seg_idx
        ),
        '[]'::jsonb
      )
      FROM delinq_agg
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_board_history_summary(uuid, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_board_history_summary(uuid, uuid, date) TO authenticated, service_role;
