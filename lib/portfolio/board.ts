// Board Report Data Aggregator & Server-side Loader
// Assembles all data required for the 6 Board Report sections

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  BUCKET_COLORS,
  BUCKETS,
  GC_VALS,
  HANDOVER_DATE,
  MR_VALS,
  PROV_RATES,
  SEGMENTS,
  SIN_DATO,
  TC_VALS,
  TG_VALS,
} from "./enrich";
import { fetchAll } from "./fetch-all";
import { DEFAULT_POLICY, loadActivePolicy } from "./policy";
import type {
  EnrichedLoan,
  EnrichedRepayment,
  PortfolioBucket,
  PortfolioIngestBatch,
  PortfolioPolicy,
  PortfolioSegment,
} from "./types";

export interface BoardLoanDetail {
  id: string;
  name: string;
  product: string;
  productIdx: number;
  segmentIdx: number;
  balance: number;
  principal_balance?: number | null;
  interest_balance?: number | null;
  dpd: number;
  bucketIdx: number;
  released: string; // YYYY-MM-DD
  isOpen: number; // 1 or 0
  loanNumber: string;
  pendingDue: number;
  comboIdx: number;
  totalDue: number;
  installments: number;
  cycle: number; // 0: monthly, 1: daily
}

export interface BoardDataset {
  asof: string;
  handover: string;
  policyVersion: string;
  dailyStart: string;
  firstMonth: string;
  segments: PortfolioSegment[];
  buckets: PortfolioBucket[];
  bucketColors: string[];
  provRates: number[];
  combos: number[][]; // [segIdx, tgIdx, tcIdx, gcIdx, mrIdx]
  filtVals: {
    tg: string[];
    tc: string[];
    gc: string[];
    mr: string[];
  };
  payM: Record<string, [number, number, number][]>; // month -> [[loanPos, prin, inc], ...]
  payD: Record<string, [number, number, number][]>; // day -> [[loanPos, prin, inc], ...]
  provM?: Record<string, [number, number][]>; // month -> [[loanPos, amount], ...]
  provD?: Record<string, [number, number][]>; // day -> [[loanPos, amount], ...]
  totalProvisionHandover?: number;
  delinq: { date: string; ci: number; d30: number; d90: number; tot: number }[];
  loanIds: string[];
  products: string[];
  details: Record<string, (string | number)[]>;
  principalBalances?: Record<string, number>;
  interestBalances?: Record<string, number>;
  snapshots: Record<string, string>; // date -> string of bucket digits per loan pos
  warnings?: string[];
  batch?: PortfolioIngestBatch | null;
  cacheVersion?: number;
}

const BOARD_CACHE_VERSION = 7;

export interface BoardLoanInput {
  source_loan_id: string;
  loan_number: string | null;
  full_name: string | null;
  product: string | null;
  segment: PortfolioSegment | string;
  segment_idx: number;
  balance: number;
  principal_balance?: number | null;
  interest_balance?: number | null;
  dpd: number;
  bucket_idx: number;
  released_date: string | null;
  is_open: boolean;
  pending_due: number | null;
  total_due_amount: number | null;
  installments_count: number | null;
  cycle_type: number | null;
  tg: string | null;
  tc: string | null;
  gc: string | null;
  mr: string | null;
}

export interface BoardHistLoanInput {
  snapshot_date: string;
  source_loan_id: string;
  segment: string;
  bucket_idx: number;
  balance: number;
  principal_balance?: number | null;
  interest_balance?: number | null;
  dpd: number;
}

export interface BoardRepaymentInput {
  source_loan_id: string;
  collection_date: string;
  principal_amount: number;
  ingresos_amount: number;
  is_real: boolean;
  is_provision?: boolean;
}

export function formatQualityWarnings(
  batch?: PortfolioIngestBatch | null,
  fallback?: {
    futurePaymentsExcludedCount?: number;
    cashAheadCount?: number;
  },
): string[] {
  const warnings: string[] = [];
  const futureExcl =
    batch?.futurePaymentsExcluded ?? fallback?.futurePaymentsExcludedCount ?? 0;
  const cashAhead = batch?.cashAheadCount ?? fallback?.cashAheadCount ?? 0;
  const provCount = batch?.provisionCount ?? 0;
  const provAmt = batch?.provisionAmount ?? 0;
  const adminCount = batch?.adminExcludedCount ?? 0;
  const adminAmt = batch?.adminExcludedAmount ?? 0;
  const unknownMethods = batch?.unknownMethods ?? [];

  if (futureExcl > 0) {
    warnings.push(
      `${futureExcl} pago(s) con fecha posterior al corte (${futureExcl === 1 ? "excluido" : "excluidos"}).`,
    );
  }
  if (cashAhead > 0) {
    warnings.push(
      `${cashAhead} préstamo(s) reclasificado(s) a "Al día" por ajuste de caja (sin monto vencido en LoanDisk).`,
    );
  }
  if (provCount > 0) {
    warnings.push(
      `${provCount} traspaso(s) a provisión por $${Math.round(provAmt).toLocaleString("en-US")} se separaron del libro y se miden en «Enviado a provisión».`,
    );
  }
  if (adminCount > 0) {
    warnings.push(
      `${adminCount} movimiento(s) administrativo(s) excluido(s) de la recaudación real ($${Math.round(adminAmt).toLocaleString("en-US")}).`,
    );
  }
  if (unknownMethods.length > 0) {
    warnings.push(
      `Métodos sin clasificar (contados como reales): ${unknownMethods.join(", ")}. Agregarlos a la lista en Política CRO.`,
    );
  }

  return warnings;
}

/**
 * Pure builder that constructs BoardDataset from normalized snapshot records.
 * Used both by loadBoardDataset (from Supabase) and by unit/parity tests.
 */
export function assembleBoardDataset(params: {
  asof: string;
  snapshotDates: string[];
  loansData: BoardLoanInput[];
  histLoans: BoardHistLoanInput[];
  repayments: BoardRepaymentInput[];
  policy?: PortfolioPolicy;
  batch?: PortfolioIngestBatch | null;
  warnings?: string[];
}): BoardDataset {
  const {
    asof,
    snapshotDates,
    loansData,
    histLoans,
    repayments,
    policy = DEFAULT_POLICY,
    batch = null,
    warnings = [],
  } = params;

  const handover = policy.handoverDate || HANDOVER_DATE;
  const buckets = policy.bucketNames || BUCKETS;
  const provRates = policy.provRates || PROV_RATES;

  // Assemble universe of loans
  const loansMap = new Map<string, BoardLoanInput>();
  for (const l of loansData) {
    loansMap.set(l.source_loan_id, l);
  }

  // Sort historical loans by snapshot_date ascending so .pop() is deterministic
  const sortedHistLoans = [...histLoans].sort((a, b) =>
    a.snapshot_date === b.snapshot_date
      ? a.source_loan_id.localeCompare(b.source_loan_id)
      : a.snapshot_date.localeCompare(b.snapshot_date),
  );

  const histLoanIds = new Set(sortedHistLoans.map((h) => h.source_loan_id));
  const universeSet = new Set<string>([...loansMap.keys(), ...histLoanIds]);
  const loanIds = Array.from(universeSet).sort((a, b) =>
    a.length === b.length ? a.localeCompare(b) : a.length - b.length,
  );
  const loanPos = new Map<string, number>();
  loanIds.forEach((id, idx) => loanPos.set(id, idx));

  // Products
  const productsSet = new Set<string>();
  for (const l of loansData) {
    if (l.product) productsSet.add(l.product);
  }
  const products = Array.from(productsSet).sort();
  const productIdxMap = new Map<string, number>();
  products.forEach((p, idx) => productIdxMap.set(p, idx));

  // Build filter lists deterministically
  const extraTg = new Set<string>();
  const extraTc = new Set<string>();
  const extraGc = new Set<string>();
  const extraMr = new Set<string>();

  for (const l of loansData) {
    if (l.tg && !TG_VALS.includes(l.tg) && l.tg !== SIN_DATO) extraTg.add(l.tg);
    if (l.tc && !TC_VALS.includes(l.tc) && l.tc !== SIN_DATO) extraTc.add(l.tc);
    if (l.gc && !GC_VALS.includes(l.gc) && l.gc !== SIN_DATO) extraGc.add(l.gc);
    if (l.mr && !MR_VALS.includes(l.mr) && l.mr !== SIN_DATO) extraMr.add(l.mr);
  }

  const filtVals = {
    tg: [...TG_VALS, ...Array.from(extraTg).sort(), SIN_DATO],
    tc: [...TC_VALS, ...Array.from(extraTc).sort(), SIN_DATO],
    gc: [...GC_VALS, ...Array.from(extraGc).sort(), SIN_DATO],
    mr: [...MR_VALS, ...Array.from(extraMr).sort(), SIN_DATO],
  };

  const fidx = {
    tg: new Map(filtVals.tg.map((v, i) => [v, i])),
    tc: new Map(filtVals.tc.map((v, i) => [v, i])),
    gc: new Map(filtVals.gc.map((v, i) => [v, i])),
    mr: new Map(filtVals.mr.map((v, i) => [v, i])),
  };

  // Combos
  const combos: number[][] = [];
  const comboKeyMap = new Map<string, number>();

  function getComboIdx(
    si: number,
    tg?: string | null,
    tc?: string | null,
    gc?: string | null,
    mr?: string | null,
  ): number {
    const key = `${si}|${tg || SIN_DATO}|${tc || SIN_DATO}|${gc || SIN_DATO}|${mr || SIN_DATO}`;
    if (!comboKeyMap.has(key)) {
      const idx = combos.length;
      comboKeyMap.set(key, idx);
      combos.push([
        si,
        fidx.tg.get(tg || SIN_DATO) ?? filtVals.tg.length - 1,
        fidx.tc.get(tc || SIN_DATO) ?? filtVals.tc.length - 1,
        fidx.gc.get(gc || SIN_DATO) ?? filtVals.gc.length - 1,
        fidx.mr.get(mr || SIN_DATO) ?? filtVals.mr.length - 1,
      ]);
    }
    return comboKeyMap.get(key)!;
  }

  // Details
  const details: Record<string, (string | number)[]> = {};

  for (const lid of loanIds) {
    const l = loansMap.get(lid);
    if (l) {
      const pIdx = l.product ? productIdxMap.get(l.product) ?? -1 : -1;
      const ci = getComboIdx(l.segment_idx, l.tg, l.tc, l.gc, l.mr);
      // Fase 2.7: installments = min(n, 1500), totalDue only if > 0
      const rawTd = Number(l.total_due_amount || 0);
      const td = rawTd > 0 ? Math.round(rawTd * 100) / 100 : 0;
      const rawNi = Number(l.installments_count || 0);
      const ni = rawNi > 0 ? Math.min(Math.floor(rawNi), 1500) : 0;

      details[lid] = [
        l.full_name || "",
        pIdx,
        l.segment_idx,
        Number(l.balance),
        l.dpd,
        l.bucket_idx,
        l.released_date || "",
        l.is_open ? 1 : 0,
        l.loan_number || lid,
        Number(l.pending_due || 0),
        ci,
        td,
        ni,
        l.cycle_type || 0,
      ];
    } else {
      // Loan in historical snapshots but not in today's loan book
      const lastHist = sortedHistLoans
        .filter((h) => h.source_loan_id === lid)
        .pop();
      const si = lastHist?.segment
        ? SEGMENTS.indexOf(lastHist.segment as PortfolioSegment)
        : 2;
      const ci = getComboIdx(si >= 0 ? si : 2);
      details[lid] = [
        "(histórico)",
        -1,
        si >= 0 ? si : 2,
        Number(lastHist?.balance || 0),
        lastHist?.dpd || 0,
        lastHist?.bucket_idx || 0,
        "",
        0,
        lid,
        0,
        ci,
        0,
        0,
        0,
      ];
    }
  }

  // Optional balance base maps
  let principalBalances: Record<string, number> | undefined;
  let interestBalances: Record<string, number> | undefined;
  for (const lid of loanIds) {
    const l = loansMap.get(lid);
    if (l) {
      const rawPrin = Number(l.principal_balance || 0);
      const rawInt = Number(l.interest_balance || 0);
      if (rawPrin > 0) {
        if (!principalBalances) principalBalances = {};
        principalBalances[lid] = rawPrin;
      }
      if (rawInt > 0) {
        if (!interestBalances) interestBalances = {};
        interestBalances[lid] = rawInt;
      }
    }
  }

  // Snapshots string matrix
  const snapshots: Record<string, string> = {};
  const histByDate = new Map<string, BoardHistLoanInput[]>();
  for (const h of sortedHistLoans) {
    if (!histByDate.has(h.snapshot_date)) {
      histByDate.set(h.snapshot_date, []);
    }
    histByDate.get(h.snapshot_date)!.push(h);
  }

  const sortedSnapshotDates = [...snapshotDates].sort();
  for (const date of sortedSnapshotDates) {
    const chars = new Array(loanIds.length).fill(".");
    const rows = histByDate.get(date) || [];
    for (const r of rows) {
      const pos = loanPos.get(r.source_loan_id);
      if (pos !== undefined) {
        chars[pos] = String(r.bucket_idx);
      }
    }
    snapshots[date] = chars.join("");
  }

  // Daily Window
  const asofDateObj = new Date(asof + "T00:00:00Z");
  const dailyStartDateObj = new Date(asofDateObj);
  dailyStartDateObj.setUTCDate(dailyStartDateObj.getUTCDate() - 400);
  const dailyStart = dailyStartDateObj.toISOString().slice(0, 10);

  // Payments payM and payD
  // Fase 2.2: Filter repayments so only loans present in the current snapshot (loansMap) are included
  const payM: Record<string, [number, number, number][]> = {};
  const payD: Record<string, [number, number, number][]> = {};
  const provM: Record<string, [number, number][]> = {};
  const provD: Record<string, [number, number][]> = {};

  const monthlyGroup = new Map<
    string,
    Map<number, { prin: number; inc: number }>
  >();
  const dailyGroup = new Map<
    string,
    Map<number, { prin: number; inc: number }>
  >();

  const monthlyProvGroup = new Map<string, Map<number, number>>();
  const dailyProvGroup = new Map<string, Map<number, number>>();

  for (const rep of repayments) {
    if (!loansMap.has(rep.source_loan_id)) continue;
    const pos = loanPos.get(rep.source_loan_id);
    if (pos === undefined) continue;

    const cdate = rep.collection_date;
    if (!cdate || cdate > asof) continue;
    const month = cdate.slice(0, 7);

    if (rep.is_provision) {
      const amt = Number(rep.principal_amount) + Number(rep.ingresos_amount);
      if (amt > 0) {
        if (!monthlyProvGroup.has(month)) monthlyProvGroup.set(month, new Map());
        const mLoans = monthlyProvGroup.get(month)!;
        mLoans.set(pos, (mLoans.get(pos) || 0) + amt);

        if (cdate >= dailyStart) {
          if (!dailyProvGroup.has(cdate)) dailyProvGroup.set(cdate, new Map());
          const dLoans = dailyProvGroup.get(cdate)!;
          dLoans.set(pos, (dLoans.get(pos) || 0) + amt);
        }
      }
      continue;
    }

    if (!rep.is_real) continue;
    const prin = Number(rep.principal_amount);
    const inc = Number(rep.ingresos_amount);

    // Monthly
    if (!monthlyGroup.has(month)) monthlyGroup.set(month, new Map());
    const mLoans = monthlyGroup.get(month)!;
    const mCur = mLoans.get(pos) || { prin: 0, inc: 0 };
    mLoans.set(pos, { prin: mCur.prin + prin, inc: mCur.inc + inc });

    // Daily (last 400 days)
    if (cdate >= dailyStart) {
      if (!dailyGroup.has(cdate)) dailyGroup.set(cdate, new Map());
      const dLoans = dailyGroup.get(cdate)!;
      const dCur = dLoans.get(pos) || { prin: 0, inc: 0 };
      dLoans.set(pos, { prin: dCur.prin + prin, inc: dCur.inc + inc });
    }
  }

  for (const [month, lmap] of Array.from(monthlyGroup.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    payM[month] = Array.from(lmap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pos, v]) => [
        pos,
        Math.round(v.prin * 100) / 100,
        Math.round(v.inc * 100) / 100,
      ]);
  }

  for (const [day, lmap] of Array.from(dailyGroup.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    payD[day] = Array.from(lmap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pos, v]) => [
        pos,
        Math.round(v.prin * 100) / 100,
        Math.round(v.inc * 100) / 100,
      ]);
  }

  for (const [month, lmap] of Array.from(monthlyProvGroup.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    provM[month] = Array.from(lmap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pos, v]) => [pos, Math.round(v * 100) / 100]);
  }

  for (const [day, lmap] of Array.from(dailyProvGroup.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    provD[day] = Array.from(lmap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pos, v]) => [pos, Math.round(v * 100) / 100]);
  }

  const allMonths = Object.keys(payM).sort();
  const firstMonth = allMonths.length > 0 ? allMonths[0] : asof.slice(0, 7);

  // Delinquency series by snapshot and combo
  const delinqMap = new Map<string, { d30: number; d90: number; tot: number }>();
  for (const h of sortedHistLoans) {
    const d = details[h.source_loan_id];
    if (!d) continue;
    const ci = d[10] as number;
    const key = `${h.snapshot_date}|${ci}`;
    const cur = delinqMap.get(key) || { d30: 0, d90: 0, tot: 0 };
    const bal = Number(h.balance);
    cur.tot += bal;
    if (h.bucket_idx >= 2) cur.d30 += bal;
    if (h.bucket_idx >= 4) cur.d90 += bal;
    delinqMap.set(key, cur);
  }

  const delinq: {
    date: string;
    ci: number;
    d30: number;
    d90: number;
    tot: number;
  }[] = [];
  for (const [key, val] of delinqMap.entries()) {
    const [date, ciStr] = key.split("|");
    delinq.push({
      date,
      ci: parseInt(ciStr, 10),
      d30: Math.round(val.d30 * 100) / 100,
      d90: Math.round(val.d90 * 100) / 100,
      tot: Math.round(val.tot * 100) / 100,
    });
  }
  delinq.sort((a, b) =>
    a.date === b.date ? a.ci - b.ci : a.date.localeCompare(b.date),
  );

  return {
    asof,
    handover,
    policyVersion: policy.version,
    dailyStart,
    firstMonth,
    segments: SEGMENTS,
    buckets,
    bucketColors: BUCKET_COLORS,
    provRates,
    combos,
    filtVals,
    payM,
    payD,
    provM,
    provD,
    delinq,
    loanIds,
    products,
    details,
    ...(principalBalances ? { principalBalances } : {}),
    ...(interestBalances ? { interestBalances } : {}),
    snapshots,
    warnings,
    batch,
  };
}

/**
 * Helper to build a BoardDataset directly from in-memory EnrichedLoan/EnrichedRepayment snapshots
 * (used for unit and Python parity testing).
 */
export function buildBoardDatasetFromEnriched(params: {
  asof: string;
  snapshotsByDate: Record<string, EnrichedLoan[]>;
  repayments: EnrichedRepayment[];
  policy?: PortfolioPolicy;
}): BoardDataset {
  const { asof, snapshotsByDate, repayments, policy = DEFAULT_POLICY } = params;
  const snapshotDates = Object.keys(snapshotsByDate).sort();
  const currentLoans = snapshotsByDate[asof] || [];

  const loansData: BoardLoanInput[] = currentLoans.map((l) => ({
    source_loan_id: l.loanId,
    loan_number: l.loanNumber,
    full_name: l.fullName,
    product: l.product,
    segment: l.segment,
    segment_idx: l.segmentIdx,
    balance: l.balance,
    principal_balance: l.principalBalance,
    interest_balance: l.interestBalance,
    dpd: l.dpd,
    bucket_idx: l.bucketIdx,
    released_date: l.releasedDate,
    is_open: l.isOpen,
    pending_due: l.pendingDue,
    total_due_amount: l.totalDueAmount,
    installments_count: l.installmentsCount,
    cycle_type: l.cycleType,
    tg: l.tg,
    tc: l.tc,
    gc: l.gc,
    mr: l.mr,
  }));

  const histLoans: BoardHistLoanInput[] = [];
  for (const date of snapshotDates) {
    for (const l of snapshotsByDate[date]) {
      if (l.isOpen) {
        histLoans.push({
          snapshot_date: date,
          source_loan_id: l.loanId,
          segment: l.segment,
          bucket_idx: l.bucketIdx,
          balance: l.balance,
          dpd: l.dpd,
        });
      }
    }
  }

  const repaymentsInput: BoardRepaymentInput[] = repayments.map((r) => ({
    source_loan_id: r.loanId,
    collection_date: r.collectionDate,
    principal_amount: r.principalAmount,
    ingresos_amount: r.ingresosAmount,
    is_real: r.isReal,
    is_provision: r.isProvision,
  }));

  return assembleBoardDataset({
    asof,
    snapshotDates,
    loansData,
    histLoans,
    repayments: repaymentsInput,
    policy,
  });
}

export async function loadBoardDataset(
  supabase: SupabaseClient,
  entityCode = "crediclaro",
  targetDate?: string,
): Promise<BoardDataset | null> {
  // 1. Resolve entity
  const { data: entity } = await supabase
    .from("portfolio_entities")
    .select("id")
    .eq("code", entityCode)
    .maybeSingle();

  if (!entity) return null;
  const entityId = entity.id;

  // 2. Fetch target snapshot (or latest completed)
  let snapQuery = supabase
    .from("portfolio_snapshots")
    .select("*")
    .eq("entity_id", entityId)
    .eq("status", "completed")
    .order("snapshot_date", { ascending: false });

  if (targetDate) {
    snapQuery = snapQuery.eq("snapshot_date", targetDate);
  }

  const { data: latestSnapshots } = await snapQuery.limit(1);
  if (!latestSnapshots || latestSnapshots.length === 0) {
    return null;
  }
  const currentSnap = latestSnapshots[0];
  const asof = currentSnap.snapshot_date as string;

  // Fast path: if snapshot has precomputed dataset cached (v6+ provM and v7 balance base), return it directly (< 50ms)
  const cached = currentSnap.cached_dataset as unknown as BoardDataset | null;
  if (
    cached &&
    typeof cached === "object" &&
    Array.isArray(cached.loanIds) &&
    cached.provM !== undefined &&
    (cached.principalBalances !== undefined ||
      cached.cacheVersion === BOARD_CACHE_VERSION)
  ) {
    return cached;
  }

  const asofDateObj = new Date(asof + "T00:00:00Z");
  const dailyStartDateObj = new Date(asofDateObj);
  dailyStartDateObj.setUTCDate(dailyStartDateObj.getUTCDate() - 400);
  const dailyStart = dailyStartDateObj.toISOString().slice(0, 10);

  // Try compact RPC summaries first to avoid 39k+ repayments & 138k+ historical loans transfer on Supabase
  type RepaymentsSummaryRpc = {
    monthly: [string, string, number, number][];
    daily: [string, string, number, number][];
    prov_monthly?: [string, string, number][];
    prov_daily?: [string, string, number][];
  };

  type HistorySummaryRpc = {
    hist_loan_ids: string[];
    hist_only_loans: Array<{
      source_loan_id: string;
      segment_idx: number;
      bucket_idx: number;
      balance: number | string;
      dpd: number;
    }>;
    snapshots: Record<string, string>;
    delinq: [
      string,
      number,
      string,
      string,
      string,
      string,
      number,
      number,
      number,
    ][];
  };

  const [summaryData, historySummary, rpcHistLoans] = await Promise.all([
    (async (): Promise<RepaymentsSummaryRpc | null> => {
      try {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc(
          "get_board_repayments_summary",
          {
            p_snapshot_id: currentSnap.id,
            p_asof: asof,
            p_daily_start: dailyStart,
          },
        );
        if (rpcErr) {
          console.error(
            "get_board_repayments_summary RPC failed:",
            rpcErr.message,
          );
          return null;
        }
        if (
          rpcRes &&
          Array.isArray((rpcRes as { monthly?: unknown }).monthly)
        ) {
          return rpcRes as RepaymentsSummaryRpc;
        }
      } catch (err) {
        console.error("get_board_repayments_summary RPC threw:", err);
      }
      return null;
    })(),
    (async (): Promise<HistorySummaryRpc | null> => {
      try {
        const { data: histRes, error: histErr } = await supabase.rpc(
          "get_board_history_summary",
          {
            p_entity_id: entityId,
            p_snapshot_id: currentSnap.id,
            p_asof: asof,
          },
        );
        if (histErr) {
          console.error(
            "get_board_history_summary RPC failed:",
            histErr.message,
          );
          return null;
        }
        if (
          histRes &&
          Array.isArray((histRes as { hist_loan_ids?: unknown }).hist_loan_ids)
        ) {
          return histRes as HistorySummaryRpc;
        }
      } catch (err) {
        console.error("get_board_history_summary RPC threw:", err);
      }
      return null;
    })(),
    Promise.resolve(null as BoardHistLoanInput[] | null),
  ]);

  // Legacy fallback RPC only if compact get_board_history_summary is unavailable
  const fallbackRpcHistLoans: BoardHistLoanInput[] | null = historySummary
    ? null
    : rpcHistLoans ??
      (await (async (): Promise<BoardHistLoanInput[] | null> => {
        try {
          const { data: histRes, error: histErr } = await supabase.rpc(
            "get_board_historical_loans",
            {
              p_entity_id: entityId,
              p_asof: asof,
            },
          );
          if (histErr) {
            console.error(
              "get_board_historical_loans RPC failed:",
              histErr.message,
            );
            return null;
          }
          if (Array.isArray(histRes)) {
            return (
              histRes as [string, string, number, number, number, number][]
            ).map(
              ([
                snapshot_date,
                source_loan_id,
                segIdx,
                bucket_idx,
                balance,
                dpd,
              ]) => ({
                snapshot_date,
                source_loan_id,
                segment: SEGMENTS[segIdx] ?? "Personal sin Garantía",
                bucket_idx: Number(bucket_idx || 0),
                balance: Number(balance || 0),
                dpd: Number(dpd || 0),
              }),
            );
          }
        } catch (err) {
          console.error("get_board_historical_loans RPC threw:", err);
        }
        return null;
      })());

  // Fetch all required datasets with bounded concurrency to avoid exhausting pool
  const [
    policy,
    allSnapshotsRes,
    loansData,
    histLoans,
    fallbackRepayments,
    batchRow,
  ] = await Promise.all([
    // Active CRO policy for asof (Fase 4.1)
    loadActivePolicy(supabase, asof),

    // All historical completed snapshots for entity
    supabase
      .from("portfolio_snapshots")
      .select("id, snapshot_date")
      .eq("entity_id", entityId)
      .eq("status", "completed")
      .lte("snapshot_date", asof)
      .order("snapshot_date", { ascending: true }),

    // All loans for current snapshot (bounded concurrency 2 for Supabase Nano)
    fetchAll<BoardLoanInput>(
      (from, to) =>
        supabase
          .from("portfolio_loans")
          .select(
            "source_loan_id, loan_number, full_name, product, segment, segment_idx, balance, principal_balance, interest_balance, dpd, bucket_idx, released_date, is_open, pending_due, total_due_amount, installments_count, cycle_type, tg, tc, gc, mr",
            { count: from === 0 ? "exact" : undefined },
          )
          .eq("snapshot_id", currentSnap.id)
          .order("id", { ascending: true })
          .range(from, to),
      1000,
      2,
    ).catch(async () =>
      // Graceful fallback if principal_balance/interest_balance migration has not run yet
      fetchAll<BoardLoanInput>(
        (from, to) =>
          supabase
            .from("portfolio_loans")
            .select(
              "source_loan_id, loan_number, full_name, product, segment, segment_idx, balance, dpd, bucket_idx, released_date, is_open, pending_due, total_due_amount, installments_count, cycle_type, tg, tc, gc, mr",
              { count: from === 0 ? "exact" : undefined },
            )
            .eq("snapshot_id", currentSnap.id)
            .order("id", { ascending: true })
            .range(from, to),
        1000,
        2,
      ),
    ),

    // All historical snapshot open loans up to asof (compact summary RPC, legacy RPC, or fallback fetchAll)
    historySummary
      ? Promise.resolve(
          (historySummary.hist_only_loans || []).map(
            (h): BoardHistLoanInput => ({
              snapshot_date: asof,
              source_loan_id: h.source_loan_id,
              segment: SEGMENTS[Number(h.segment_idx)] ?? "Personal sin Garantía",
              bucket_idx: Number(h.bucket_idx || 0),
              balance: Number(h.balance || 0),
              dpd: Number(h.dpd || 0),
            }),
          ),
        )
      : fallbackRpcHistLoans
        ? Promise.resolve(fallbackRpcHistLoans)
        : fetchAll<BoardHistLoanInput>(
            (from, to) =>
              supabase
                .from("portfolio_loans")
                .select(
                  "snapshot_date, source_loan_id, segment, bucket_idx, balance, dpd",
                  { count: from === 0 ? "exact" : undefined },
                )
                .eq("entity_id", entityId)
                .eq("is_open", true)
                .lte("snapshot_date", asof)
                .order("snapshot_date", { ascending: true })
                .order("source_loan_id", { ascending: true })
                .range(from, to),
            1000,
            2,
          ),

    // Fallback real repayments (only if summary RPC was not available)
    summaryData
      ? Promise.resolve([] as BoardRepaymentInput[])
      : fetchAll<BoardRepaymentInput>(
          (from, to) =>
            supabase
              .from("portfolio_loan_repayments")
              .select(
                "source_loan_id, collection_date, principal_amount, ingresos_amount, is_real, is_admin, method_raw",
                { count: from === 0 ? "exact" : undefined },
              )
              .eq("snapshot_id", currentSnap.id)
              .order("id", { ascending: true })
              .range(from, to)
              .then((res) => {
                if (!res.data) return res;
                return {
                  ...res,
                  data: (
                    res.data as Array<{
                      source_loan_id: string;
                      collection_date: string;
                      principal_amount: number | string;
                      ingresos_amount: number | string;
                      is_real: boolean;
                      method_raw?: string | null;
                    }>
                  ).map((r): BoardRepaymentInput => {
                    const norm = (r.method_raw || "").trim().toLowerCase();
                    const isProv = norm === "provision" || norm === "traspaso a provision";
                    return {
                      source_loan_id: r.source_loan_id,
                      collection_date: r.collection_date,
                      principal_amount: Number(r.principal_amount || 0),
                      ingresos_amount: Number(r.ingresos_amount || 0),
                      is_real: isProv ? false : r.is_real,
                      is_provision: isProv,
                    };
                  }),
                };
              }),
          1000,
          2,
        ),

    // Latest ingest batch for quality warnings (Fase 4.3)
    supabase
      .from("portfolio_ingest_batches")
      .select("*")
      .eq("snapshot_id", currentSnap.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(
        (res) => res.data,
        () => null,
      ),
  ]);

  const snapshotDates = (allSnapshotsRes?.data || []).map(
    (s) => s.snapshot_date as string,
  );

  let batch: PortfolioIngestBatch | null = null;
  if (batchRow) {
    batch = {
      id: batchRow.id,
      snapshotId: batchRow.snapshot_id,
      sha256Loans: batchRow.sha256_loans,
      sha256Repayments: batchRow.sha256_repayments,
      rowsLoans: Number(batchRow.rows_loans || 0),
      rowsRepayments: Number(batchRow.rows_repayments || 0),
      sumBalanceSource: Number(batchRow.sum_balance_source || 0),
      sumBalanceIngested: Number(batchRow.sum_balance_ingested || 0),
      futurePaymentsExcluded: Number(batchRow.future_payments_excluded || 0),
      cashAheadCount: Number(batchRow.cash_ahead_count || 0),
      provisionCount: Number(batchRow.provision_count || 0),
      provisionAmount: Number(batchRow.provision_amount || 0),
      adminExcludedCount: Number(batchRow.admin_excluded_count || 0),
      adminExcludedAmount: Number(batchRow.admin_excluded_amount || 0),
      unknownMethods: Array.isArray(batchRow.unknown_methods)
        ? batchRow.unknown_methods
        : [],
      missingCustomFields: Array.isArray(batchRow.missing_custom_fields)
        ? batchRow.missing_custom_fields
        : [],
      missingReleasedDateCount: Number(
        batchRow.missing_released_date_count || 0,
      ),
      uploadedBy: batchRow.uploaded_by,
      createdAt: batchRow.created_at,
    };
  }

  const warnings = formatQualityWarnings(batch, {
    futurePaymentsExcludedCount: Number(
      currentSnap.future_payments_excluded_count || 0,
    ),
    cashAheadCount: Number(currentSnap.cash_ahead_count || 0),
  });

  const repaymentsInput: BoardRepaymentInput[] = [];
  if (summaryData?.monthly) {
    for (const [loanId, month, prin, inc] of summaryData.monthly) {
      repaymentsInput.push({
        source_loan_id: loanId,
        collection_date: `${month}-01`,
        principal_amount: prin,
        ingresos_amount: inc,
        is_real: true,
      });
    }
    if (Array.isArray(summaryData.prov_monthly)) {
      for (const [loanId, month, amt] of summaryData.prov_monthly) {
        repaymentsInput.push({
          source_loan_id: loanId,
          collection_date: `${month}-01`,
          principal_amount: amt,
          ingresos_amount: 0,
          is_real: false,
          is_provision: true,
        });
      }
    }
  } else {
    repaymentsInput.push(...fallbackRepayments);
  }

  const dataset = assembleBoardDataset({
    asof,
    snapshotDates,
    loansData,
    histLoans,
    repayments: repaymentsInput,
    policy,
    batch,
    warnings,
  });

  if (historySummary) {
    const finalLoanPos = new Map<string, number>();
    dataset.loanIds.forEach((id, idx) => finalLoanPos.set(id, idx));

    // Remap compact historical snapshot strings onto final dataset.loanIds positions
    const histLoanIds = historySummary.hist_loan_ids;
    const histToFinalPos = new Int32Array(histLoanIds.length).fill(-1);
    for (let i = 0; i < histLoanIds.length; i++) {
      const pos = finalLoanPos.get(histLoanIds[i]);
      if (pos !== undefined) histToFinalPos[i] = pos;
    }

    const totalLen = dataset.loanIds.length;
    const remappedSnapshots: Record<string, string> = {};
    for (const date of [...snapshotDates].sort()) {
      const rawVec = historySummary.snapshots[date];
      if (!rawVec) {
        remappedSnapshots[date] = ".".repeat(totalLen);
        continue;
      }
      const chars = new Array<string>(totalLen).fill(".");
      const n = Math.min(rawVec.length, histToFinalPos.length);
      for (let i = 0; i < n; i++) {
        const ch = rawVec[i];
        if (ch !== ".") {
          const dest = histToFinalPos[i];
          if (dest >= 0) chars[dest] = ch;
        }
      }
      remappedSnapshots[date] = chars.join("");
    }
    dataset.snapshots = remappedSnapshots;

    // Remap aggregated delinquency rows to dataset.combos indices
    const fidx = {
      tg: new Map(dataset.filtVals.tg.map((v, i) => [v, i])),
      tc: new Map(dataset.filtVals.tc.map((v, i) => [v, i])),
      gc: new Map(dataset.filtVals.gc.map((v, i) => [v, i])),
      mr: new Map(dataset.filtVals.mr.map((v, i) => [v, i])),
    };
    const comboKeyMap = new Map<string, number>();
    dataset.combos.forEach((c, idx) => {
      comboKeyMap.set(`${c[0]}|${c[1]}|${c[2]}|${c[3]}|${c[4]}`, idx);
    });

    const delinqMap = new Map<
      string,
      { d30: number; d90: number; tot: number }
    >();
    for (const [sd, segIdx, tg, tc, gc, mr, d30, d90, tot] of historySummary.delinq) {
      const tgIdx = fidx.tg.get(tg || SIN_DATO) ?? dataset.filtVals.tg.length - 1;
      const tcIdx = fidx.tc.get(tc || SIN_DATO) ?? dataset.filtVals.tc.length - 1;
      const gcIdx = fidx.gc.get(gc || SIN_DATO) ?? dataset.filtVals.gc.length - 1;
      const mrIdx = fidx.mr.get(mr || SIN_DATO) ?? dataset.filtVals.mr.length - 1;
      const cKey = `${segIdx}|${tgIdx}|${tcIdx}|${gcIdx}|${mrIdx}`;
      let ci = comboKeyMap.get(cKey);
      if (ci === undefined) {
        ci = dataset.combos.length;
        dataset.combos.push([segIdx, tgIdx, tcIdx, gcIdx, mrIdx]);
        comboKeyMap.set(cKey, ci);
      }
      const dKey = `${sd}|${ci}`;
      const cur = delinqMap.get(dKey) || { d30: 0, d90: 0, tot: 0 };
      cur.d30 += Number(d30 || 0);
      cur.d90 += Number(d90 || 0);
      cur.tot += Number(tot || 0);
      delinqMap.set(dKey, cur);
    }

    const delinq: {
      date: string;
      ci: number;
      d30: number;
      d90: number;
      tot: number;
    }[] = [];
    for (const [key, val] of delinqMap.entries()) {
      const [date, ciStr] = key.split("|");
      delinq.push({
        date,
        ci: parseInt(ciStr, 10),
        d30: Math.round(val.d30 * 100) / 100,
        d90: Math.round(val.d90 * 100) / 100,
        tot: Math.round(val.tot * 100) / 100,
      });
    }
    delinq.sort((a, b) =>
      a.date === b.date ? a.ci - b.ci : a.date.localeCompare(b.date),
    );
    dataset.delinq = delinq;
  }

  if (summaryData?.daily) {
    const loanPos = new Map<string, number>();
    dataset.loanIds.forEach((id, idx) => loanPos.set(id, idx));

    const dailyGroup = new Map<
      string,
      Map<number, { prin: number; inc: number }>
    >();
    for (const [loanId, cdate, prin, inc] of summaryData.daily) {
      const pos = loanPos.get(loanId);
      if (pos === undefined) continue;
      if (!dailyGroup.has(cdate)) dailyGroup.set(cdate, new Map());
      const dLoans = dailyGroup.get(cdate)!;
      const cur = dLoans.get(pos) || { prin: 0, inc: 0 };
      dLoans.set(pos, { prin: cur.prin + prin, inc: cur.inc + inc });
    }

    const payD: Record<string, [number, number, number][]> = {};
    for (const [day, lmap] of Array.from(dailyGroup.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      payD[day] = Array.from(lmap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([pos, v]) => [
          pos,
          Math.round(v.prin * 100) / 100,
          Math.round(v.inc * 100) / 100,
        ]);
    }
    dataset.payD = payD;

    if (Array.isArray(summaryData.prov_daily)) {
      const provDailyGroup = new Map<string, Map<number, number>>();
      for (const [loanId, cdate, amt] of summaryData.prov_daily) {
        const pos = loanPos.get(loanId);
        if (pos === undefined) continue;
        if (!provDailyGroup.has(cdate)) provDailyGroup.set(cdate, new Map());
        const dLoans = provDailyGroup.get(cdate)!;
        dLoans.set(pos, (dLoans.get(pos) || 0) + amt);
      }

      const provD: Record<string, [number, number][]> = {};
      for (const [day, lmap] of Array.from(provDailyGroup.entries()).sort(
        (a, b) => a[0].localeCompare(b[0]),
      )) {
        provD[day] = Array.from(lmap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([pos, amt]) => [pos, Math.round(amt * 100) / 100]);
      }
      dataset.provD = provD;
    }
  }

  // Persist computed dataset to cache for subsequent instant loads (< 50ms)
  const cachedPayload: BoardDataset = {
    ...dataset,
    cacheVersion: BOARD_CACHE_VERSION,
  };
  await supabase
    .from("portfolio_snapshots")
    .update({ cached_dataset: cachedPayload })
    .eq("id", currentSnap.id)
    .then(
      (res) => {
        if (res.error) {
          console.error("Failed to persist cached_dataset:", res.error.message);
        }
      },
      (err) => console.error("Failed to persist cached_dataset:", err),
    );

  return cachedPayload;
}
