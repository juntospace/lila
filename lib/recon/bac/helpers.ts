// Lightweight BAC display/parsing helpers and Edge Function DTO types for Next.js UI/exports.
// All heavy reconciliation logic (parsing, hashing, ingest, batch pairing, recompute)
// lives exclusively in `supabase/functions/bac-recon/`.

export interface IngestResult {
  uploadId: string | null;
  fileWasDuplicate: boolean;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  dateRangeAdded: { start: string; end: string } | null;
  dateRangeOverlap: { start: string; end: string } | null;
  prsConfirmedThisRun: number;
  reversalsPaired: number;
  reversalsUnpaired: number;
  prBatchesPending: number;
  warnings: string[];
}

export interface RecomputeStats {
  reversalsPaired: number;
  reversalsUnpaired: number;
  prsConfirmed: number;
  prsRejected: number;
  prsPending: number;
  daRejected: number;
  daPendingPair: number;
  dasReparsed: number;
  txnCount: number;
  preexistingLinks: number;
  unpairedDaInput: number;
  daBatchesFound: number;
  daBatchesLinked: number;
  prBatchesFound: number;
  prBatchesConsumed: number;
  prBatchesPending: number;
  prsAutoConfirmedByBatch: number;
  unmatchedDaCount: number;
  unpairedLinkConflict: number;
  autoLinksWiped: number;
  aliasesLoaded: number;
}

// "DVTO AM04-JORGE MIGUEL DIAZ P" → { returnCode: 'AM04', payerNameRaw: '...' }.
export function parseDvtoDescription(
  desc: string,
): { returnCode?: string; payerNameRaw?: string } {
  const m = desc.match(/^\s*(?:DVTO|RCZO)\s+([A-Z0-9]{2,8})\s*[\-–—:.]?\s*(.+)$/i);
  if (!m) return {};
  return { returnCode: m[1].toUpperCase(), payerNameRaw: m[2].trim() };
}

// "Tef DCD de Jorge Miguel Diaz P" → "Jorge Miguel Diaz P".
export function extractPRPayerName(desc: string): string | null {
  const m =
    desc.match(/\bDCD\s+de\s+(.+)$/i) ??
    desc.match(/\bACH\s+CRE\s+(.+)$/i) ??
    desc.match(/\bACH\s+XPR\s*:?\s*(.+)$/i) ??
    desc.match(/\bde\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function namesMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  if (shorter.length < 6) return false;
  return longer.startsWith(shorter);
}
