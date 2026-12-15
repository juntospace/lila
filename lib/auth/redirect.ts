/**
 * Sanitizes a post-login `next` redirect target so it can only point to a
 * relative path on the same origin. Blocks protocol-relative (`//`), scheme
 * prefixes (`https:`), backslashes, and whitespace control characters.
 */
export function sanitizeNextPath(
  raw: string | null | undefined,
  fallback = "/",
): string {
  const safeFallback = fallback.startsWith("/") && !fallback.startsWith("//")
    ? fallback
    : "/";

  if (!raw) return safeFallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return safeFallback;
  }
  if (/[\s\\]/.test(trimmed)) {
    return safeFallback;
  }
  try {
    const parsed = new URL(trimmed, "https://lila.local");
    if (parsed.origin !== "https://lila.local") {
      return safeFallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return safeFallback;
  }
}
