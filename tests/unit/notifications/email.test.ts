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

describe("operator welcome email notifications (Resend)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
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

  it("skips gracefully when RESEND_API_KEY is not configured", async () => {
    serverEnvMock.mockReturnValue({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      RESEND_API_KEY: undefined,
      EMAIL_FROM: undefined,
    });

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);

    expect(result).toEqual({
      delivered: false,
      skippedReason: "missing_api_key",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends email via Resend REST API when RESEND_API_KEY is set", async () => {
    serverEnvMock.mockReturnValue({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      RESEND_API_KEY: "re_test_123",
      EMAIL_FROM: "LILA <noreply@somosjunto.com>",
    });

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "email_123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);

    expect(result).toEqual({ delivered: true, providerId: "email_123" });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer re_test_123",
    );
    const body = JSON.parse(String(init.body)) as {
      from: string;
      to: string[];
      subject: string;
    };
    expect(body.from).toBe("LILA <noreply@somosjunto.com>");
    expect(body.to).toEqual(["maria@somosjunto.com"]);
  });

  it("returns structured failure without throwing on Resend HTTP error", async () => {
    serverEnvMock.mockReturnValue({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      RESEND_API_KEY: "re_test_123",
      EMAIL_FROM: "LILA <noreply@somosjunto.com>",
    });

    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response("Domain not verified", { status: 403 }),
      ) as unknown as typeof fetch;

    const result = await sendOperatorWelcomeEmail(SAMPLE_INPUT);
    expect(result.delivered).toBe(false);
    if (!result.delivered) {
      expect(result.error).toContain("403");
    }
  });
});
