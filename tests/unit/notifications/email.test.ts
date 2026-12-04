import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { serverEnvMock } = vi.hoisted(() => ({
  serverEnvMock: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: serverEnvMock,
}));

import {
  buildOperatorWelcomeEmail,
  sendOperatorWelcomeEmail,
} from "@/lib/notifications/email";

const SAMPLE_INPUT = {
  to: "maria@somosjunto.com",
  firstName: "María",
  lastName: "Gómez",
  roleLabel: "Oficial de Operaciones",
  invitedByName: "Admin User",
  loginUrl: "https://lila.somosjunto.com/login",
};

describe("operator welcome email notifications (Supabase Edge Function -> Resend)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    serverEnvMock.mockReturnValue({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service_secret_123",
      EMAIL_FROM: undefined,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("builds HTML and plain-text templates with escaped values and login link", () => {
    const built = buildOperatorWelcomeEmail({
      ...SAMPLE_INPUT,
      firstName: 'María <script>"xss"</script>',
    });

    expect(built.subject).toContain("LILA");
    expect(built.html).toContain("&lt;script&gt;");
    expect(built.html).not.toContain("<script>");
    expect(built.html).toContain(SAMPLE_INPUT.loginUrl);
    expect(built.text).toContain(SAMPLE_INPUT.to);
    expect(built.text).toContain(SAMPLE_INPUT.roleLabel);
  });

  it("returns missing_api_key when Supabase Edge Function reports RESEND_API_KEY is missing", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ delivered: false, skippedReason: "missing_api_key" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);

    expect(result).toEqual({
      delivered: false,
      skippedReason: "missing_api_key",
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("sends email via the send-email Supabase Edge Function using service role auth", async () => {
    serverEnvMock.mockReturnValue({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321/",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service_secret_123",
      EMAIL_FROM: "LILA <noreply@somosjunto.com>",
    });

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ delivered: true, providerId: "email_123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);

    expect(result).toEqual({ delivered: true, providerId: "email_123" });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:54321/functions/v1/send-email");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer service_secret_123");
    expect(headers.apikey).toBe("service_secret_123");
    const body = JSON.parse(String(init.body)) as {
      from: string;
      to: string[];
      subject: string;
    };
    expect(body.from).toBe("LILA <noreply@somosjunto.com>");
    expect(body.to).toEqual(["maria@somosjunto.com"]);
  });

  it("returns structured failure without throwing on Edge Function HTTP error", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response("Function not found", { status: 404 }),
      ) as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);
    expect(result.delivered).toBe(false);
    if (!result.delivered) {
      expect(result.error).toContain("404");
    }
  });

  it("returns structured failure when Edge Function reports a Resend delivery error", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ delivered: false, error: "Resend HTTP 403: Domain not verified" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    ) as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);
    expect(result).toEqual({
      delivered: false,
      error: "Resend HTTP 403: Domain not verified",
    });
  });
});
