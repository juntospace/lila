import "@supabase/functions-js/edge-runtime.d.ts";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const DEFAULT_EMAIL_FROM = "LILA · Junto <noreply@somosjunto.com>";

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_RECIPIENTS = 10;
const MAX_BODY_BYTES = 200_000;

function hasCrlf(value: string): boolean {
  return /[\r\n]/.test(value);
}

function getCorsHeaders(): Record<string, string> {
  const allowedOrigin = (Deno.env.get("ALLOWED_ORIGIN") ?? "").trim();
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Vary"] = "Origin";
  }
  return headers;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...getCorsHeaders(), "Content-Type": "application/json" },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function extractStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) extractStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      extractStrings(v, out);
    }
  }
}

function getAllowedSecretKeys(): string[] {
  const keys: string[] = [];
  const legacyServiceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  if (legacyServiceKey) keys.push(legacyServiceKey);

  const secretKeysEnv = (Deno.env.get("SUPABASE_SECRET_KEYS") ?? "").trim();
  if (secretKeysEnv) {
    if (secretKeysEnv.startsWith("{") || secretKeysEnv.startsWith("[")) {
      try {
        extractStrings(JSON.parse(secretKeysEnv), keys);
      } catch {
        // fall through to comma split
      }
    }
    for (const part of secretKeysEnv.split(",")) {
      const trimmed = part.trim();
      if (trimmed) keys.push(trimmed);
    }
  }
  return keys;
}

async function isAuthorizedServiceRole(req: Request): Promise<boolean> {
  const allowedKeys = getAllowedSecretKeys();

  const candidates: string[] = [];
  const authHeader = req.headers.get("Authorization") ?? "";
  const bearerToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (bearerToken) candidates.push(bearerToken);

  const apiKeyHeader = (req.headers.get("apikey") ?? "").trim();
  if (apiKeyHeader && apiKeyHeader !== bearerToken) {
    candidates.push(apiKeyHeader);
  }

  if (candidates.length === 0) return false;

  // Fast path: direct match against injected env secret keys
  for (const candidate of candidates) {
    for (const key of allowedKeys) {
      if (timingSafeEqual(candidate, key)) {
        return true;
      }
    }
  }

  // Authoritative fallback: verify key against this project's GoTrue admin endpoint
  // (only valid service_role / sb_secret_ keys for this project receive 200 OK).
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  if (!supabaseUrl) return false;

  for (const candidate of candidates) {
    try {
      const res = await fetch(`${supabaseUrl}/auth/v1/admin/users?per_page=1`, {
        method: "GET",
        headers: {
          apikey: candidate,
          Authorization: `Bearer ${candidate}`,
        },
      });
      await res.body?.cancel();
      if (res.ok) return true;
    } catch {
      // ignore network error and try next candidate
    }
  }

  return false;
}

type SendEmailPayload = {
  to?: string | string[];
  subject?: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
};

export default {
  fetch: async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: getCorsHeaders() });
    }

    if (req.method !== "POST") {
      return jsonResponse({ delivered: false, error: "Method not allowed" }, 405);
    }

    if (!(await isAuthorizedServiceRole(req))) {
      return jsonResponse(
        { delivered: false, error: "Unauthorized: service role key required" },
        401,
      );
    }

    let body: SendEmailPayload;
    try {
      body = (await req.json()) as SendEmailPayload;
    } catch {
      return jsonResponse({ delivered: false, error: "Invalid JSON body" }, 400);
    }

    const recipients = (Array.isArray(body.to) ? body.to : body.to ? [body.to] : [])
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);

    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    const html = typeof body.html === "string" ? body.html : "";
    const text = typeof body.text === "string" ? body.text : undefined;

    if (recipients.length === 0 || !subject || !html) {
      return jsonResponse(
        {
          delivered: false,
          error: "Missing required fields: 'to', 'subject', and 'html' are required",
        },
        400,
      );
    }

    if (recipients.length > MAX_RECIPIENTS) {
      return jsonResponse(
        { delivered: false, error: `Too many recipients (max ${MAX_RECIPIENTS})` },
        400,
      );
    }

    if (recipients.some((r) => !EMAIL_RE.test(r) || hasCrlf(r))) {
      return jsonResponse(
        { delivered: false, error: "Invalid recipient email address" },
        400,
      );
    }

    if (hasCrlf(subject)) {
      return jsonResponse(
        { delivered: false, error: "Invalid characters in subject" },
        400,
      );
    }

    if (html.length > MAX_BODY_BYTES || (text && text.length > MAX_BODY_BYTES)) {
      return jsonResponse(
        { delivered: false, error: "Email body exceeds size limit" },
        413,
      );
    }

    const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
    if (!resendApiKey) {
      console.info(
        `[send-email] RESEND_API_KEY no configurada en Supabase — envío omitido para ${recipients.join(", ")}`,
      );
      return jsonResponse({
        delivered: false,
        skippedReason: "missing_api_key",
      });
    }

    const defaultFrom = (Deno.env.get("EMAIL_FROM") ?? "").trim() || DEFAULT_EMAIL_FROM;
    const requestedFrom = typeof body.from === "string" ? body.from.trim() : "";
    let from = defaultFrom;
    if (requestedFrom) {
      if (hasCrlf(requestedFrom) || !/@somosjunto\.com>?$/i.test(requestedFrom)) {
        return jsonResponse(
          { delivered: false, error: "Sender domain not allowed" },
          400,
        );
      }
      from = requestedFrom;
    }

    const resendBody: Record<string, unknown> = {
      from,
      to: recipients,
      subject,
      html,
    };
    if (text) resendBody.text = text;
    if (typeof body.replyTo === "string" && body.replyTo.trim()) {
      const replyTo = body.replyTo.trim();
      if (hasCrlf(replyTo) || !EMAIL_RE.test(replyTo)) {
        return jsonResponse(
          { delivered: false, error: "Invalid replyTo email address" },
          400,
        );
      }
      resendBody.reply_to = replyTo;
    }

    try {
      const response = await fetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(resendBody),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        console.error(
          `[send-email] Resend returned ${response.status} for ${recipients.join(", ")}: ${errorText}`,
        );
        return jsonResponse({
          delivered: false,
          error: `Resend HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 180)}` : ""}`,
        });
      }

      const data = (await response.json().catch(() => ({}))) as { id?: string };
      return jsonResponse({
        delivered: true,
        providerId: data.id ?? "resend-ok",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown network error";
      console.error(`[send-email] Failed to call Resend:`, message);
      return jsonResponse({
        delivered: false,
        error: message,
      });
    }
  },
};
