// Account-wide recompute: batch-aware pairing for every DA in the
// account, then reconcile each PR/DA's state against link presence,
// auto-confirmations from consumed PR batches, and manual operator
// overrides. (File-clock confirmation was retired in Tier 5 PR 3.)
//
// Used by the ingest pipeline at the end of every upload, by the standalone
// "Recompute" admin action, and by deleteUpload after wiping a file.
//
// Recompute is idempotent: every run wipes the account's existing AUTO
// links and re-runs the linker over all PRs and DAs. Manual operator
// pairings (match_strategy='manual') are NEVER touched. This guarantees
// that the linker always sees the full set of un-paired PRs/DAs and
// produces the same output regardless of what's currently in the DB —
// at the cost of O(N) link rewrites per recompute, which the operator
// invokes infrequently.
//
// Implementation note — why we DON'T rely on PostgREST embedded relations:
//
// Earlier versions of this code used `recon_links!fk(...)` embeds to check
// "is this PR/DA already paired". That looked elegant but had two problems:
//
//   1. PostgREST returns embedded relations as a single OBJECT (not array)
//      for 1-to-1 joins — both recon_links FKs are 1-to-1 here (pr_txn_id
//      PK, da_txn_id UNIQUE). Reading .length on an object is undefined,
//      which silently treats every paired row as unpaired (PR #7 was a fix
//      for that exact case).
//
//   2. Even after handling object-vs-array, the embed reflects only the
//      committed state at query time. Across many sequential HTTP requests
//      in a tight loop, there are corner cases — connection pooling,
//      transaction visibility — where the just-inserted link isn't visible
//      yet, and the next iteration tries to pair against an already-paired
//      PR.
//
// We pre-fetch all recon_links for the account into in-memory Sets at the
// start of recompute and use those Sets as the sole source of truth for
// pairing eligibility. After each successful link insert we mutate the
// Sets so subsequent iterations see the new link immediately, with no
// dependency on embed shape or read-after-write timing.
//
// Pairing model:
//
//   Reference-ordered batch linking. PR batches (rows sharing a
//   `Referencia`) are sorted by reference ascending; DA batches (runs
//   of consecutive sequence numbers) by start sequence ascending. Each
//   DA batch consumes a contiguous prefix of remaining PR batches
//   until its DAs are paired. PRs in any consumed PR batch that didn't
//   pair are auto-confirmed (the bank kept the funds). No date filter
//   is applied — the linker trusts reference order alone.

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  groupDABatches,
  groupPRBatches,
  linkAllBatches,
  type DARowForBatch,
  type PRRowForBatch,
} from "./batches.ts";
import {
  aliasMatch,
  extractPRPayerName,
  namesMatch,
  normalizeName,
  type AliasMap,
} from "./classify.ts";
import { parseDvtoDescription } from "./parser.ts";
/**
 * Returns the working day immediately before `iso` (YYYY-MM-DD), skipping
 * weekends. Mon → previous Fri; Tue → Mon; Sat/Sun → previous Fri.
 */
function previousWorkingDay(iso: string): string {
  const t = Date.parse(iso + "T00:00:00Z");
  if (Number.isNaN(t)) {
    throw new Error(`previousWorkingDay: invalid ISO date "${iso}"`);
  }
  const cursor = new Date(t);
  do {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  } while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6);
  return cursor.toISOString().slice(0, 10);
}

/**
 * Subtracts `days` working days from `isoDate` (YYYY-MM-DD), skipping weekends.
 */
export function subtractWorkingDays(isoDate: string, days: number): string {
  let current = isoDate;
  for (let i = 0; i < days; i++) {
    current = previousWorkingDay(current);
  }
  return current;
}

const SUPABASE_PAGE_LIMIT = 1000;
const SUPABASE_PAGE_SAFETY_CAP = 200_000;
// 100 keeps `?id=in.(uuid1,...,uuid100)` URLs well under 4 KB. PostgREST
// and the Supabase gateway can silently drop tail entries on longer URLs
// (~8 KB limit), which made revalidateLinks miss bad pairings that lived
// past chunk position 100 — diagnostic showed `revalidated=0` with bad
// pairings still in DB. Same chunk size the export route uses.
const ID_CHUNK = 100;

export interface RecomputeStats {
  reversalsPaired: number;
  reversalsUnpaired: number;
  prsConfirmed: number;
  prsRejected: number;
  prsPending: number;
  daRejected: number;
  daPendingPair: number;
  /** DAs whose description was re-parsed and now has a return_code/payer name. */
  dasReparsed: number;
  /** Diagnostic — total recon_transactions for this account. */
  txnCount: number;
  /** Diagnostic — links found in DB at the start of the recompute (PR side). */
  preexistingLinks: number;
  /** Diagnostic — DAs in the account at the start of the linker pass. */
  unpairedDaInput: number;
  /** Diagnostic — DA batches the linker produced. */
  daBatchesFound: number;
  /** Diagnostic — DA batches that linked to one or more PR batches. */
  daBatchesLinked: number;
  /** Diagnostic — PR batches the linker produced. */
  prBatchesFound: number;
  /** Diagnostic — PR batches consumed by a link (rejected + auto-confirmed). */
  prBatchesConsumed: number;
  /** Diagnostic — PR batches the linker left unconsumed. Genuine
   *  "no DA returned" cases the operator may want to confirm manually. */
  prBatchesPending: number;
  /** Diagnostic — PRs auto-confirmed because their batch was consumed but they weren't paired. */
  prsAutoConfirmedByBatch: number;
  /** Diagnostic — DAs that the linker could not pair against any PR. In
   *  well-behaved data this is 0; non-zero signals a data error (missing
   *  PR rows, alias gap, name corruption, or genuinely-stranded DA). */
  unmatchedDaCount: number;
  /** Diagnostic — link inserts that hit a unique violation (race / stale Set). */
  unpairedLinkConflict: number;
  /** Auto links deleted at the start of the recompute (always wiped + redone). */
  autoLinksWiped: number;
  /** Diagnostic — operator-curated name aliases loaded for this account. */
  aliasesLoaded: number;
}

export interface RecomputeOptions {
  /**
   * Number of working days for the active sliding window (default: 15).
   * Unconsolidated items ('pending' PRs, 'pending_pair' DAs) are ALWAYS
   * included regardless of window size.
   */
  windowDays?: number;
  /**
   * Optional explicit start date for the window (YYYY-MM-DD).
   */
  fromDate?: string;
  /**
   * Set true to force a full account lifetime recompute (wipes all auto links
   * and loads all historical transactions).
   */
  fullLifetime?: boolean;
}

export async function recomputeAccount(
  supabase: SupabaseClient,
  accountId: string,
  uploadedBy?: string | null,
  options?: RecomputeOptions,
): Promise<RecomputeStats> {
  // Determine window start date
  let windowStartDate: string | undefined;
  if (options?.fullLifetime) {
    windowStartDate = undefined;
  } else if (options?.fromDate) {
    windowStartDate = options.fromDate;
  } else {
    const windowDays = options?.windowDays ?? 15;
    const { data: maxTxnData } = await supabase
      .from("recon_transactions")
      .select("posted_at")
      .eq("account_id", accountId)
      .order("posted_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const todayInPanama = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Panama",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const anchorDate = (maxTxnData?.posted_at as string | null) ?? todayInPanama;
    windowStartDate = subtractWorkingDays(anchorDate, windowDays);
  }

  // 1. Pre-fetch recon_links within the active window (plus all manual pairs).
  //    Used for: (a) diagnostic counts, (b) input to wipeAutoLinks,
  //    (c) survivors fed into the state recompute.
  const { linkedPrIds, linkedDaIds, links } = await fetchLinkedTxnIds(
    supabase,
    accountId,
    windowStartDate,
  );
  const preexistingLinks = linkedPrIds.size;

  // 1a. Wipe auto links within the active window. Manual pairings stay put.
  const autoLinksWiped = await wipeAutoLinks(
    supabase,
    links,
    linkedPrIds,
    linkedDaIds,
    accountId,
    windowStartDate,
  );

  // 2. Load operator-curated aliases. The linker consults these AFTER the
  //    prefix match fails, so this is a no-op when no aliases exist.
  const aliases = await fetchAliasMap(supabase, accountId);
  const aliasesLoaded = aliases.size;

  // 3. Batch-aware pairing. Load unpaired PR + DA in the active window
  //    (or unconsolidated lifetime items), run the pure linker, persist new links.
  const unpairedPRs = await fetchUnpairedPRs(
    supabase,
    accountId,
    linkedPrIds,
    windowStartDate,
  );
  const unpairedDAs = await fetchUnpairedDAs(
    supabase,
    accountId,
    linkedDaIds,
    windowStartDate,
  );
  const unpairedDaInput = unpairedDAs.length;

  const prBatches = groupPRBatches(unpairedPRs);
  const daBatches = groupDABatches(unpairedDAs);

  const linkResult = linkAllBatches(prBatches, daBatches, {
    nameMatcher: (prName, daName) =>
      namesMatch(prName, daName) || aliasMatch(prName, daName, aliases),
    normalize: normalizeName,
    extractPRPayer: extractPRPayerName,
    maxPRBatchWorkingDays: 3,
  });

  let reversalsPaired = 0;
  let unpairedLinkConflict = 0;
  const unmatchedDaCount = linkResult.links.reduce(
    (acc, link) => acc + link.unmatchedDaIds.length,
    0,
  );
  // The linker's confirmedPrIds is the source of truth for auto-confirm:
  // it lists every PR in a consumed PR batch that didn't pair (whether
  // the batch had any pairings or none). We use this directly — no
  // post-hoc derivation from recon_links is needed because every recompute
  // wipes + recreates links, so the in-memory linker output IS the
  // authoritative state.
  const autoConfirmedPrIds = new Set<string>();
  const allPairings: { prId: string; daId: string }[] = [];
  const batchMatchedDaIds = new Set<string>();

  for (const link of linkResult.links) {
    for (const id of link.confirmedPrIds) autoConfirmedPrIds.add(id);
    for (const p of link.pairings) {
      allPairings.push(p);
      batchMatchedDaIds.add(p.daId);
    }
  }

  // Second pass: FIFO matching for DAs left unmatched by batch assignment
  // (e.g. cross-day DAs like July 3 DAs matching July 2 PRs).
  const batchPairedPrIds = new Set(allPairings.map((p) => p.prId));
  const remainingPRs = unpairedPRs.filter((p) => !batchPairedPrIds.has(p.id));
  const remainingDAs = unpairedDAs.filter((d) => !batchMatchedDaIds.has(d.id));

  // Sort remaining DAs and PRs by posted_at ASC
  remainingDAs.sort((a, b) => (a.posted_at < b.posted_at ? -1 : 1));
  remainingPRs.sort((a, b) => (a.posted_at < b.posted_at ? -1 : 1));

  // Pre-process remaining PRs for fast O(1) attribute lookup inside nested loop
  const preparedPRs = remainingPRs.map((pr) => {
    const prPayer = extractPRPayerName(pr.description);
    return {
      ...pr,
      prNameNorm: prPayer ? normalizeName(prPayer) : null,
    };
  });

  // Group remaining PRs by amountMinor for O(1) lookup
  const prsByAmount = new Map<bigint, typeof preparedPRs>();
  for (const pr of preparedPRs) {
    const list = prsByAmount.get(pr.amountMinor) ?? [];
    list.push(pr);
    prsByAmount.set(pr.amountMinor, list);
  }

  const usedFifoPrIds = new Set<string>();
  const daMinDates = new Map<string, string>();

  for (const da of remainingDAs) {
    if (!da.payerNameRaw) continue;
    const candidates = prsByAmount.get(da.amountMinor);
    if (!candidates || candidates.length === 0) continue;

    const daNameNorm = normalizeName(da.payerNameRaw);
    let minPrDate = daMinDates.get(da.posted_at);
    if (!minPrDate) {
      minPrDate = previousWorkingDay(da.posted_at);
      daMinDates.set(da.posted_at, minPrDate);
    }

    // Prefer same-day PRs over previous-day PRs (sort candidates by posted_at DESC)
    const sortedCandidates = [...candidates].sort((a, b) =>
      b.posted_at.localeCompare(a.posted_at),
    );

    for (const pr of sortedCandidates) {
      if (usedFifoPrIds.has(pr.id)) continue;
      if (pr.posted_at > da.posted_at) continue;
      // Strict 1 working day window: DA must arrive on the same day or the next working day after PR
      if (minPrDate > pr.posted_at) continue;
      if (!pr.prNameNorm) continue;

      if (
        namesMatch(pr.prNameNorm, daNameNorm) ||
        aliasMatch(pr.prNameNorm, daNameNorm, aliases)
      ) {
        allPairings.push({ prId: pr.id, daId: da.id });
        usedFifoPrIds.add(pr.id);
        break;
      }
    }
  }

  const isValidUuid =
    uploadedBy &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      uploadedBy,
    );
  const persisted = await persistAllBatchLinks(
    supabase,
    allPairings,
    isValidUuid ? uploadedBy : null,
    linkedPrIds,
    linkedDaIds,
  );
  reversalsPaired = persisted.paired;
  unpairedLinkConflict = persisted.conflicts;
  const reversalsUnpaired = unmatchedDaCount;
  const prsAutoConfirmedByBatch = autoConfirmedPrIds.size;

  // 4. Recompute PR + DA states from the Sets + auto-confirm set.
  //    File-clock confirmation was retired in Tier 5 PR 3 — a PR confirms
  //    only via batch-link consumption or explicit operator action.
  const prStats = await recomputePRStates(
    supabase,
    accountId,
    linkedPrIds,
    autoConfirmedPrIds,
    windowStartDate,
  );
  const daStats = await recomputeDAStates(
    supabase,
    accountId,
    linkedDaIds,
    windowStartDate,
  );

  const { count: txnCount } = await supabase
    .from("recon_transactions")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId);

  return {
    reversalsPaired,
    reversalsUnpaired,
    prsConfirmed: prStats.confirmed,
    prsRejected: prStats.rejected,
    prsPending: prStats.pending,
    daRejected: daStats.rejected,
    daPendingPair: daStats.pendingPair,
    dasReparsed: 0,
    txnCount: txnCount ?? 0,
    preexistingLinks,
    unpairedDaInput,
    daBatchesFound: daBatches.length,
    daBatchesLinked: linkResult.links.length,
    prBatchesFound: prBatches.length,
    prBatchesConsumed:
      prBatches.length - linkResult.unconsumedPRBatchReferences.length,
    prBatchesPending: linkResult.unconsumedPRBatchReferences.length,
    prsAutoConfirmedByBatch,
    unmatchedDaCount,
    unpairedLinkConflict,
    autoLinksWiped,
    aliasesLoaded,
  };
}

/**
 * Pre-fetch every operator-confirmed (PR-name, DA-name) alias for this
 * account into a Map<pr_name, Set<da_name>>. The pairing pass uses this
 * to accept matches that the prefix-based namesMatch would have missed.
 */
async function fetchAliasMap(
  supabase: SupabaseClient,
  accountId: string,
): Promise<AliasMap> {
  const map: AliasMap = new Map();
  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    const { data, error } = await supabase
      .from("name_aliases")
      .select("pr_name_normalized, da_name_normalized")
      .eq("account_id", accountId)
      .order("id", { ascending: true })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const row of data) {
      const pr = row.pr_name_normalized as string;
      const da = row.da_name_normalized as string;
      const set = map.get(pr) ?? new Set<string>();
      set.add(da);
      map.set(pr, set);
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }
  return map;
}

// =============================================================
// Internals
// =============================================================

const BATCH_INSERT_CHUNK = 1000;

function checkError(error: unknown): void {
  if (!error) return;
  if (error instanceof Error) throw error;
  if (typeof error === "object") {
    const errObj = error as Record<string, unknown>;
    const msg =
      (errObj.message as string) ||
      (errObj.details as string) ||
      (errObj.error_description as string) ||
      JSON.stringify(error);
    throw new Error(msg);
  }
  throw new Error(String(error));
}

export async function reparseUnparsedDAs(
  supabase: SupabaseClient,
  accountId: string,
): Promise<number> {
  let updated = 0;
  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    const { data, error } = await supabase
      .from("recon_transactions")
      .select("id, description, payer_name_raw")
      .eq("account_id", accountId)
      .eq("code", "DA")
      .is("return_code", null)
      .order("id", { ascending: true })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    checkError(error);
    if (!data || data.length === 0) break;
    const updates = [];
    for (const row of data) {
      const parsed = parseDvtoDescription((row.description as string | null) ?? "");
      if (!parsed.returnCode) continue;
      updates.push(
        supabase
          .from("recon_transactions")
          .update({
            return_code: parsed.returnCode,
            payer_name_raw:
              (row.payer_name_raw as string | null) ?? parsed.payerNameRaw ?? null,
          })
          .eq("id", row.id),
      );
    }
    if (updates.length > 0) {
      const results = await Promise.all(updates);
      for (const r of results) {
        checkError(r.error);
      }
      updated += updates.length;
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }
  return updated;
}

interface LinkRow {
  pr_txn_id: string;
  da_txn_id: string;
  match_strategy: string;
}

/**
 * Walk recon_links rows for this account and build Sets of their ids plus raw link rows.
 * When windowStartDate is provided, fetches all manual pairings + links within the active window.
 */
async function fetchLinkedTxnIds(
  supabase: SupabaseClient,
  accountId: string,
  windowStartDate?: string,
): Promise<{
  linkedPrIds: Set<string>;
  linkedDaIds: Set<string>;
  links: LinkRow[];
}> {
  const linkedPrIds = new Set<string>();
  const linkedDaIds = new Set<string>();
  const linksByPrId = new Map<string, LinkRow>();

  const ingestRows = (
    rows: { pr_txn_id: unknown; da_txn_id: unknown; match_strategy: unknown }[],
  ) => {
    for (const l of rows) {
      const prId = l.pr_txn_id as string;
      const daId = l.da_txn_id as string;
      linkedPrIds.add(prId);
      linkedDaIds.add(daId);
      linksByPrId.set(prId, {
        pr_txn_id: prId,
        da_txn_id: daId,
        match_strategy: l.match_strategy as string,
      });
    }
  };

  if (windowStartDate) {
    // 1. Always load all manual pairings for the account (so manual pairs are never lost)
    const { data: manualData, error: manualErr } = await supabase
      .from("recon_links")
      .select("pr_txn_id, da_txn_id, match_strategy, recon_transactions!recon_links_pr_txn_id_fkey!inner(account_id)")
      .eq("recon_transactions.account_id", accountId)
      .eq("match_strategy", "manual");
    checkError(manualErr);
    if (manualData) ingestRows(manualData);

    // 2. Load links within the active window (posted_at >= windowStartDate)
    let cursor = 0;
    while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
      const { data, error } = await supabase
        .from("recon_links")
        .select("pr_txn_id, da_txn_id, match_strategy, recon_transactions!recon_links_pr_txn_id_fkey!inner(account_id, posted_at)")
        .eq("recon_transactions.account_id", accountId)
        .gte("recon_transactions.posted_at", windowStartDate)
        .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);

      checkError(error);
      if (!data || data.length === 0) break;
      ingestRows(data);
      if (data.length < SUPABASE_PAGE_LIMIT) break;
      cursor += SUPABASE_PAGE_LIMIT;
    }
  } else {
    // Full lifetime query
    let cursor = 0;
    while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
      const { data, error } = await supabase
        .from("recon_links")
        .select("pr_txn_id, da_txn_id, match_strategy, recon_transactions!recon_links_pr_txn_id_fkey!inner(account_id)")
        .eq("recon_transactions.account_id", accountId)
        .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);

      checkError(error);
      if (!data || data.length === 0) break;
      ingestRows(data);
      if (data.length < SUPABASE_PAGE_LIMIT) break;
      cursor += SUPABASE_PAGE_LIMIT;
    }
  }

  return { linkedPrIds, linkedDaIds, links: Array.from(linksByPrId.values()) };
}

const AUTO_STRATEGIES = new Set(["auto_fifo_name_amount", "auto_batch_link"]);

/**
 * Delete auto recon_links in the account (or within the active window) and remove
 * their ids from the in-memory Sets. Manual operator pairings stay put.
 */
async function wipeAutoLinks(
  supabase: SupabaseClient,
  links: LinkRow[],
  linkedPrIds: Set<string>,
  linkedDaIds: Set<string>,
  accountId?: string,
  windowStartDate?: string,
): Promise<number> {
  const autoPrIds: string[] = [];
  const autoDaIds: string[] = [];
  for (const l of links) {
    if (!AUTO_STRATEGIES.has(l.match_strategy)) continue;
    autoPrIds.push(l.pr_txn_id);
    autoDaIds.push(l.da_txn_id);
  }
  if (autoPrIds.length === 0) return 0;

  // Try fast server-side RPC first
  if (accountId) {
    const { data: rpcDeleted, error: rpcErr } = await supabase.rpc(
      "recon_wipe_auto_links",
      {
        p_account_id: accountId,
        p_since_date: windowStartDate ?? null,
      },
    );
    if (!rpcErr && typeof rpcDeleted === "number") {
      for (const id of autoPrIds) linkedPrIds.delete(id);
      for (const id of autoDaIds) linkedDaIds.delete(id);
      return rpcDeleted;
    }
  }

  const CONCURRENCY = 5;
  for (let i = 0; i < autoPrIds.length; i += ID_CHUNK * CONCURRENCY) {
    const batchPromises = [];
    for (let c = 0; c < CONCURRENCY && i + c * ID_CHUNK < autoPrIds.length; c++) {
      const chunk = autoPrIds.slice(i + c * ID_CHUNK, i + (c + 1) * ID_CHUNK);
      batchPromises.push(
        supabase.from("recon_links").delete().in("pr_txn_id", chunk),
      );
    }
    const results = await Promise.all(batchPromises);
    for (const r of results) checkError(r.error);
  }

  for (const id of autoPrIds) linkedPrIds.delete(id);
  for (const id of autoDaIds) linkedDaIds.delete(id);
  return autoPrIds.length;
}

async function fetchUnpairedPRs(
  supabase: SupabaseClient,
  accountId: string,
  linkedPrIds: Set<string>,
  windowStartDate?: string,
): Promise<PRRowForBatch[]> {
  const all: PRRowForBatch[] = [];
  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    let query = supabase
      .from("recon_transactions")
      .select("id, posted_at, rail_native_ref, credit_minor, description")
      .eq("account_id", accountId)
      .eq("code", "PR");

    if (windowStartDate) {
      query = query.or(`posted_at.gte.${windowStartDate},state.in.(pending,pending_pair)`);
    }

    const { data, error } = await query
      .order("posted_at", { ascending: true })
      .order("id", { ascending: true })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    checkError(error);
    if (!data || data.length === 0) break;
    for (const row of data) {
      const id = row.id as string;
      if (linkedPrIds.has(id)) continue;
      const ref = (row.rail_native_ref as string | null) ?? "";
      if (!ref) continue;
      const desc = (row.description as string | null) ?? "";
      const rawPayer = extractPRPayerName(desc);
      all.push({
        id,
        posted_at: row.posted_at as string,
        reference: ref,
        amountMinor: BigInt(String(row.credit_minor)),
        description: desc,
        normPayerName: rawPayer ? normalizeName(rawPayer) : null,
      });
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }
  return all;
}

async function fetchUnpairedDAs(
  supabase: SupabaseClient,
  accountId: string,
  linkedDaIds: Set<string>,
  windowStartDate?: string,
): Promise<DARowForBatch[]> {
  const all: DARowForBatch[] = [];
  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    let query = supabase
      .from("recon_transactions")
      .select("id, posted_at, rail_native_ref, debit_minor, payer_name_raw")
      .eq("account_id", accountId)
      .eq("code", "DA");

    if (windowStartDate) {
      query = query.or(`posted_at.gte.${windowStartDate},state.in.(pending,pending_pair)`);
    }

    const { data, error } = await query
      .order("posted_at", { ascending: true })
      .order("id", { ascending: true })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    checkError(error);
    if (!data || data.length === 0) break;
    for (const row of data) {
      const id = row.id as string;
      if (linkedDaIds.has(id)) continue;
      const ref = (row.rail_native_ref as string | null) ?? "";
      if (!ref) continue;
      const rawPayer = row.payer_name_raw as string | null;
      all.push({
        id,
        posted_at: row.posted_at as string,
        reference: ref,
        amountMinor: BigInt(String(row.debit_minor)),
        payerNameRaw: rawPayer,
        normPayerName: rawPayer ? normalizeName(rawPayer) : null,
      });
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }
  return all;
}

async function persistAllBatchLinks(
  supabase: SupabaseClient,
  pairings: { prId: string; daId: string }[],
  uploadedBy: string | null,
  linkedPrIds: Set<string>,
  linkedDaIds: Set<string>,
): Promise<{ paired: number; conflicts: number }> {
  let paired = 0;
  let conflicts = 0;
  if (pairings.length === 0) return { paired: 0, conflicts: 0 };

  const rows = pairings.map((p) => ({
    pr_txn_id: p.prId,
    da_txn_id: p.daId,
    match_strategy: "auto_batch_link",
    matched_by: uploadedBy,
  }));

  for (let i = 0; i < rows.length; i += BATCH_INSERT_CHUNK) {
    const chunk = rows.slice(i, i + BATCH_INSERT_CHUNK);
    const { data, error } = await supabase
      .from("recon_links")
      .insert(chunk)
      .select("pr_txn_id, da_txn_id");

    if (error) {
      const errObj = error as { code?: string };
      if (errObj.code === "23505") {
        for (const r of chunk) {
          const { error: singleErr } = await supabase.from("recon_links").insert(r);
          const singleErrObj = singleErr as { code?: string } | null;
          if (singleErrObj?.code === "23505") {
            conflicts++;
          } else if (singleErr) {
            checkError(singleErr);
          } else {
            linkedPrIds.add(r.pr_txn_id);
            linkedDaIds.add(r.da_txn_id);
            paired++;
          }
        }
        continue;
      }
      checkError(error);
    }

    if (data) {
      for (const r of data) {
        linkedPrIds.add(r.pr_txn_id as string);
        linkedDaIds.add(r.da_txn_id as string);
        paired++;
      }
    }
  }

  return { paired, conflicts };
}

/**
 * Evaluates whether a statement upload confirms clearing compensation.
 * Conditions:
 * 1. Primary rule (BAC Operations): If saldo_diferido_minor is present,
 *    and equals 0, the bank has $0.00 retained/deferred items. All clearings are settled.
 *    If > 0, items remain deferred/pending.
 * 2. Fallback rule (when extract lacks explicit saldo_diferido cell):
 *    - If downloaded on a calendar date (in Panama) after statementEndDate, the day is closed.
 *    - If downloaded on the same date, time in Panama must be >= 14:30 (after afternoon ACH clearing cutoff).
 */
export function isSameDayBatchCompensated(
  statementDownloadedAt: string | null | undefined,
  saldoDiferidoMinor: bigint | number | string | null | undefined,
  statementEndDate?: string | null | undefined,
): boolean {
  if (saldoDiferidoMinor !== null && saldoDiferidoMinor !== undefined) {
    try {
      return BigInt(saldoDiferidoMinor) === 0n;
    } catch {
      return false;
    }
  }

  if (!statementDownloadedAt) return false;
  const d = new Date(statementDownloadedAt);
  if (Number.isNaN(d.getTime())) return false;

  const panamaDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Panama",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);

  const panamaTime = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Panama",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);

  if (statementEndDate && panamaDate > statementEndDate) {
    return true;
  }

  return panamaTime >= "14:30";
}

async function recomputePRStates(
  supabase: SupabaseClient,
  accountId: string,
  linkedPrIds: Set<string>,
  autoConfirmedPrIds: Set<string>,
  windowStartDate?: string,
): Promise<{ confirmed: number; rejected: number; pending: number }> {
  const prRows: { id: string; state: string; posted_at: string }[] = [];
  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    let query = supabase
      .from("recon_transactions")
      .select("id, state, posted_at")
      .eq("account_id", accountId)
      .eq("code", "PR");

    if (windowStartDate) {
      query = query.or(`posted_at.gte.${windowStartDate},state.in.(pending,pending_pair)`);
    }

    const { data, error } = await query
      .order("id", { ascending: true })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    checkError(error);
    if (!data || data.length === 0) break;
    for (const pr of data) {
      prRows.push({
        id: pr.id as string,
        state: pr.state as string,
        posted_at: pr.posted_at as string,
      });
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }

  // Calculate max date across ALL account transactions (PR, DA, 4C)
  // so cutoffDate updates properly even if a newly uploaded file contains only DAs/4Cs.
  const { data: maxTxnData } = await supabase
    .from("recon_transactions")
    .select("posted_at")
    .eq("account_id", accountId)
    .order("posted_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const maxAccountDate: string | null = (maxTxnData?.posted_at as string | null) ?? null;

  // Fetch the most recent upload by coverage & statement timestamp (not just
  // upload insertion order) so backfilling an older historical file never
  // overrides today's compensation metadata.
  const { data: latestUploadData } = await supabase
    .from("recon_uploads")
    .select("statement_downloaded_at, saldo_diferido_minor, date_range_end")
    .eq("account_id", accountId)
    .order("date_range_end", { ascending: false, nullsFirst: false })
    .order("statement_downloaded_at", { ascending: false, nullsFirst: false })
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const isSameDayCompensated = isSameDayBatchCompensated(
    latestUploadData?.statement_downloaded_at as string | null,
    latestUploadData?.saldo_diferido_minor as string | number | null,
    latestUploadData?.date_range_end as string | null,
  );

  const uploadCoversMaxDate =
    !latestUploadData?.date_range_end ||
    !maxAccountDate ||
    (latestUploadData.date_range_end as string) >= maxAccountDate;

  const sameDayConfirmedEligible =
    isSameDayCompensated && uploadCoversMaxDate;

  const overrides = await fetchManualOverrides(supabase, accountId);

  const buckets = {
    confirmed: [] as string[],
    rejected: [] as string[],
    pending: [] as string[],
  };
  const counts = { confirmed: 0, rejected: 0, pending: 0 };

  const todayInPanama = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Panama",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  // If the latest statement covering maxAccountDate explicitly reported
  // saldo_diferido_minor > 0 and no statement covering a later date has been
  // uploaded yet, keep maxAccountDate open even after midnight — otherwise a
  // morning recompute before uploading today's file would prematurely confirm
  // batches whose DAs haven't arrived yet.
  let hasExplicitPendingDiferido = false;
  if (
    maxAccountDate &&
    latestUploadData?.saldo_diferido_minor !== null &&
    latestUploadData?.saldo_diferido_minor !== undefined &&
    (!latestUploadData.date_range_end ||
      (latestUploadData.date_range_end as string) <= maxAccountDate)
  ) {
    try {
      hasExplicitPendingDiferido = BigInt(latestUploadData.saldo_diferido_minor) > 0n;
    } catch {
      hasExplicitPendingDiferido = false;
    }
  }

  const isMaxDatePast =
    maxAccountDate != null &&
    maxAccountDate < todayInPanama &&
    !hasExplicitPendingDiferido;
  const isMaxDateClosed = isMaxDatePast || sameDayConfirmedEligible;

  const cutoffDate = maxAccountDate
    ? (isMaxDateClosed ? maxAccountDate : previousWorkingDay(maxAccountDate))
    : null;

  for (const pr of prRows) {
    const id = pr.id;
    let targetState = "pending";

    if (linkedPrIds.has(id)) {
      targetState = "rejected";
    } else {
      const override = overrides.get(id);
      if (override === "confirmed" || override === "rejected" || override === "pending") {
        targetState = override;
      } else if (
        (cutoffDate && pr.posted_at <= cutoffDate) ||
        (autoConfirmedPrIds.has(id) && isMaxDateClosed && maxAccountDate && pr.posted_at <= maxAccountDate) ||
        (autoConfirmedPrIds.has(id) && maxAccountDate && pr.posted_at < maxAccountDate) ||
        (sameDayConfirmedEligible && maxAccountDate && pr.posted_at === maxAccountDate)
      ) {
        targetState = "confirmed";
      }
    }

    counts[targetState as keyof typeof counts]++;

    // Only update DB if the state actually changed!
    if (pr.state !== targetState) {
      buckets[targetState as keyof typeof buckets].push(id);
    }
  }

  await applyStateUpdates(supabase, "rejected", buckets.rejected);
  await applyStateUpdates(supabase, "confirmed", buckets.confirmed);
  await applyStateUpdates(supabase, "pending", buckets.pending);

  if (windowStartDate) {
    const [priorConf, priorRej] = await Promise.all([
      supabase
        .from("recon_transactions")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId)
        .eq("code", "PR")
        .eq("state", "confirmed")
        .lt("posted_at", windowStartDate),
      supabase
        .from("recon_transactions")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId)
        .eq("code", "PR")
        .eq("state", "rejected")
        .lt("posted_at", windowStartDate),
    ]);
    checkError(priorConf.error);
    checkError(priorRej.error);
    counts.confirmed += priorConf.count ?? 0;
    counts.rejected += priorRej.count ?? 0;
  }

  return counts;
}

async function fetchManualOverrides(
  supabase: SupabaseClient,
  accountId: string,
): Promise<Map<string, string>> {
  const overrides = new Map<string, string>();
  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    const { data, error } = await supabase
      .from("recon_manual_actions")
      .select("txn_id, new_state, acted_at, recon_transactions!inner(account_id)")
      .eq("recon_transactions.account_id", accountId)
      .order("acted_at", { ascending: false })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    checkError(error);
    if (!data || data.length === 0) break;
    for (const a of data) {
      const txnId = a.txn_id as string;
      const newState = a.new_state as string | null;
      if (!newState) continue;
      if (!overrides.has(txnId)) overrides.set(txnId, newState);
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }
  return overrides;
}

async function recomputeDAStates(
  supabase: SupabaseClient,
  accountId: string,
  linkedDaIds: Set<string>,
  windowStartDate?: string,
): Promise<{ rejected: number; pendingPair: number }> {
  const buckets = { rejected: [] as string[], pending_pair: [] as string[] };
  const counts = { rejected: 0, pendingPair: 0 };

  let cursor = 0;
  while (cursor < SUPABASE_PAGE_SAFETY_CAP) {
    let query = supabase
      .from("recon_transactions")
      .select("id, state")
      .eq("account_id", accountId)
      .eq("code", "DA");

    if (windowStartDate) {
      query = query.or(`posted_at.gte.${windowStartDate},state.in.(pending,pending_pair)`);
    }

    const { data, error } = await query
      .order("id", { ascending: true })
      .range(cursor, cursor + SUPABASE_PAGE_LIMIT - 1);
    checkError(error);
    if (!data || data.length === 0) break;
    for (const da of data) {
      const id = da.id as string;
      const currentState = da.state as string;
      const targetState = linkedDaIds.has(id) ? "rejected" : "pending_pair";

      if (targetState === "rejected") counts.rejected++;
      else counts.pendingPair++;

      if (currentState !== targetState) {
        buckets[targetState as keyof typeof buckets].push(id);
      }
    }
    if (data.length < SUPABASE_PAGE_LIMIT) break;
    cursor += SUPABASE_PAGE_LIMIT;
  }

  await applyStateUpdates(supabase, "rejected", buckets.rejected);
  await applyStateUpdates(supabase, "pending_pair", buckets.pending_pair);

  if (windowStartDate) {
    const { count: priorRej, error: priorErr } = await supabase
      .from("recon_transactions")
      .select("id", { count: "exact", head: true })
      .eq("account_id", accountId)
      .eq("code", "DA")
      .eq("state", "rejected")
      .lt("posted_at", windowStartDate);
    checkError(priorErr);
    counts.rejected += priorRej ?? 0;
  }

  return counts;
}

async function applyStateUpdates(
  supabase: SupabaseClient,
  state: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;

  // Try fast server-side bulk update RPC first
  const { error: rpcErr } = await supabase.rpc("recon_bulk_update_states", {
    p_txn_ids: ids,
    p_state: state,
  });
  if (!rpcErr) return;

  const CONCURRENCY = 5;
  for (let i = 0; i < ids.length; i += ID_CHUNK * CONCURRENCY) {
    const batchPromises = [];
    for (let c = 0; c < CONCURRENCY && i + c * ID_CHUNK < ids.length; c++) {
      const chunk = ids.slice(i + c * ID_CHUNK, i + (c + 1) * ID_CHUNK);
      batchPromises.push(
        supabase.from("recon_transactions").update({ state }).in("id", chunk),
      );
    }
    const results = await Promise.all(batchPromises);
    for (const r of results) checkError(r.error);
  }
}
