import { serverEnv } from "@/lib/env";

const SEND_EMAIL_FUNCTION_PATH = "/functions/v1/send-email";

export type OperatorWelcomeEmailInput = {
  to: string;
  firstName: string;
  lastName: string;
  roleLabel: string;
  invitedByName: string;
  loginUrl: string;
};

export type EmailSendResult =
  | { delivered: true; providerId: string }
  | {
      delivered: false;
      skippedReason?: "missing_api_key";
      error?: string;
    };

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Builds the HTML and plain-text payloads for the operator onboarding notification email.
 */
export function buildOperatorWelcomeEmail(input: OperatorWelcomeEmailInput): {
  subject: string;
  html: string;
  text: string;
} {
  const fullName = `${input.firstName} ${input.lastName}`.trim();
  const safeFirstName = escapeHtml(input.firstName.trim() || "Hola");
  const safeEmail = escapeHtml(input.to);
  const safeRole = escapeHtml(input.roleLabel);
  const safeInviter = escapeHtml(input.invitedByName);
  const safeLoginUrl = escapeHtml(input.loginUrl);

  const subject = "Fuiste agregado al proyecto LILA · Junto";

  const text = [
    `Hola ${input.firstName.trim() || fullName},`,
    "",
    `${input.invitedByName} te ha agregado como usuario al sistema LILA (Junto) con el rol "${input.roleLabel}".`,
    "",
    `Ya puedes iniciar sesión directamente con tu cuenta de Google (${input.to}) sin necesidad de configurar una contraseña:`,
    input.loginUrl,
    "",
    "Si no reconoces este acceso, por favor comunícate con el equipo de administración de Junto.",
    "",
    "— Equipo LILA · Junto",
  ].join("\n");

  const html = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#0a0b0f;color:#e6e8ee;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0a0b0f;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#11131a;border:1px solid #1f2330;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:28px 32px 20px;border-bottom:1px solid #1f2330;">
                <div style="font-size:22px;font-weight:700;letter-spacing:-0.02em;color:#e6e8ee;">LILA</div>
                <div style="margin-top:4px;font-size:12px;color:#9ba0b0;">Lending Intelligence and Loan Automation · Junto</div>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 32px;">
                <h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#e6e8ee;">
                  Hola ${safeFirstName}, ya tienes acceso a LILA
                </h1>
                <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#9ba0b0;">
                  <strong style="color:#e6e8ee;">${safeInviter}</strong> te ha agregado al proyecto <strong style="color:#e6e8ee;">LILA</strong> con el rol asignado <strong style="color:#e6e8ee;">${safeRole}</strong>.
                </p>
                <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#9ba0b0;">
                  Tu correo <strong style="color:#e6e8ee;">${safeEmail}</strong> ya está habilitado. Puedes ingresar de inmediato usando el botón <strong style="color:#e6e8ee;">Continuar con Google</strong> sin necesidad de crear contraseña.
                </p>
                <table role="presentation" cellspacing="0" cellpadding="0">
                  <tr>
                    <td style="border-radius:10px;background-color:#4f6bff;">
                      <a href="${safeLoginUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
                        Ingresar a LILA con Google
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#6b7080;">
                  Si el botón no funciona, copia y pega este enlace en tu navegador:<br />
                  <a href="${safeLoginUrl}" style="color:#8eaeff;text-decoration:underline;word-break:break-all;">${safeLoginUrl}</a>
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 32px;border-top:1px solid #1f2330;font-size:12px;color:#6b7080;">
                © ${new Date().getFullYear()} Junto · Panamá. Este es un correo automático de notificación de acceso.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

/**
 * Sends a transactional notification email via the `send-email` Supabase Edge Function
 * (which holds `RESEND_API_KEY` and calls Resend's REST API).
 *
 * Resilient by design: if `RESEND_API_KEY` is not configured in Supabase secrets
 * or the Edge Function / Resend returns an error, it returns a structured failure
 * without throwing so user provisioning is never rolled back due to an email delivery issue.
 */
export async function sendOperatorWelcomeEmail(
  input: OperatorWelcomeEmailInput,
): Promise<EmailSendResult> {
  const env = serverEnv();
  const { subject, html, text } = buildOperatorWelcomeEmail(input);

  const baseUrl = env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, "");
  const endpoint = `${baseUrl}${SEND_EMAIL_FUNCTION_PATH}`;

  const payload: Record<string, unknown> = {
    to: [input.to],
    subject,
    html,
    text,
  };
  if (env.EMAIL_FROM) {
    payload.from = env.EMAIL_FROM;
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      console.error(
        `[email] Supabase send-email returned ${response.status} for ${input.to}: ${errorText}`,
      );
      return {
        delivered: false,
        error: `Supabase send-email HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 180)}` : ""}`,
      };
    }

    const body = (await response.json().catch(() => ({}))) as Partial<EmailSendResult> & {
      delivered?: boolean;
      providerId?: string;
      skippedReason?: "missing_api_key";
      error?: string;
    };

    if (body.delivered) {
      return {
        delivered: true,
        providerId: body.providerId ?? "resend-ok",
      };
    }

    if (body.skippedReason === "missing_api_key") {
      console.info(
        `[email] RESEND_API_KEY no configurada en Supabase — notificación de alta omitida para ${input.to} (login: ${input.loginUrl})`,
      );
      return { delivered: false, skippedReason: "missing_api_key" };
    }

    return {
      delivered: false,
      error: body.error ?? "Error desconocido al enviar correo desde Supabase",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown network error";
    console.error(`[email] Failed to send welcome email to ${input.to}:`, message);
    return { delivered: false, error: message };
  }
}
