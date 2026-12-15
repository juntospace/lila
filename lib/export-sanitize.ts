const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel injection) on untrusted
 * string values by prefixing a leading single quote when the string begins
 * with `=`, `+`, `-`, `@`, `\t`, or `\r`.
 */
export function sanitizeSpreadsheetCell<T>(value: T): T {
  if (typeof value !== "string") return value;
  if (FORMULA_TRIGGER_RE.test(value)) {
    return `'${value}` as unknown as T;
  }
  return value;
}

/**
 * Sanitizes dynamic segments interpolated into Content-Disposition filenames.
 */
export function sanitizeFilenamePart(value: string, fallback = "export"): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned || fallback;
}
