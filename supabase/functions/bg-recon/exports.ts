// Pure module barrel export for Banco General (CCBG v2) reconciliation engine.
// Used by unit/integration tests so tests execute directly against the Edge Function
// source of truth without importing Deno runtime handlers (`index.ts`).

export * from "./types.ts";
export * from "./formatters.ts";
export * from "./consolidation.ts";
export * from "./reconcile.ts";
export * from "./recompute.ts";
export * from "./snapshot-sync.ts";
export { parseBgStatement } from "./parsers/statement.ts";
export { parseBgAchDetail } from "./parsers/ach-detail.ts";
export { parseBgYappyReport } from "./parsers/yappy.ts";
export { parseBgAchDetailPdfText } from "./parsers/pdf-detail.ts";
export {
  detectAndParseBgFile,
  serializeBgParsedFile,
  deserializeBgParsedFile,
  BG_PARSER_VERSION,
  type BgDetectedFileResult,
} from "./parsers/sniffer.ts";
export {
  parseAmountFloat,
  parseAmountMinor,
  parseIsoDate,
  extractDownloadTimestamp,
  removeAccents,
} from "./parsers/utils.ts";
