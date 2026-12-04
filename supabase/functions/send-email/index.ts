import "@supabase/functions-js/edge-runtime.d.ts";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const DEFAULT_EMAIL_FROM = "LILA · Junto <noreply@somosjunto.com>";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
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

function isAuthorizedServiceRole(req: Request): boolean {
  const serviceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  if (!serviceKey) return false;

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;

  return timingSafeEqual(token, serviceKey);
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
      return new Response("ok", { headers: corsHeaders });
    }

    if (req.method !== "POST") {
      return jsonResponse({ delivered: false, error: "Method not allowed" }, 405);
    }

    if (!isAuthorizedServiceRole(req)) {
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

    const from =
      (typeof body.from === "string" && body.from.trim()) ||
      (Deno.env.get("EMAIL_FROM") ?? "").trim() ||
      DEFAULT_EMAIL_FROM;

    const resendBody: Record<string, unknown> = {
      from,
      to: recipients,
      subject,
      html,
    };
    if (text) resendBody.text = text;
    if (typeof body.replyTo === "string" && body.replyTo.trim()) {
      resendBody.reply_to = body.replyTo.trim();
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
