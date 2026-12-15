import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AuthError, requireAuth } from "./auth.ts";

function buildUnsignedServiceRoleToken(): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const payload = btoa(JSON.stringify({ role: "service_role", sub: "attacker" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${header}.${payload}.forged-signature`;
}

Deno.test("requireAuth: rejects missing Authorization header with AuthError (401)", async () => {
  const req = new Request("http://localhost/test", { method: "POST" });
  await assertRejects(
    () => requireAuth(req),
    AuthError,
    "Missing Authorization header",
  );
});

Deno.test("requireAuth: rejects forged unsigned service_role JWT with AuthError (401)", async () => {
  const prevServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const prevSecretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const prevUrl = Deno.env.get("SUPABASE_URL");
  const prevAnon = Deno.env.get("SUPABASE_ANON_KEY");

  try {
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "real-super-secret-service-key");
    Deno.env.delete("SUPABASE_SECRET_KEYS");
    Deno.env.delete("SUPABASE_URL");
    Deno.env.delete("SUPABASE_ANON_KEY");

    const forgedToken = buildUnsignedServiceRoleToken();
    const req = new Request("http://localhost/test", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${forgedToken}`,
        "x-user-id": "victim-user-id",
      },
    });

    await assertRejects(() => requireAuth(req), AuthError);
  } finally {
    if (prevServiceKey !== undefined) Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", prevServiceKey);
    else Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    if (prevSecretKeys !== undefined) Deno.env.set("SUPABASE_SECRET_KEYS", prevSecretKeys);
    else Deno.env.delete("SUPABASE_SECRET_KEYS");
    if (prevUrl !== undefined) Deno.env.set("SUPABASE_URL", prevUrl);
    else Deno.env.delete("SUPABASE_URL");
    if (prevAnon !== undefined) Deno.env.set("SUPABASE_ANON_KEY", prevAnon);
    else Deno.env.delete("SUPABASE_ANON_KEY");
  }
});

Deno.test("requireAuth: accepts exact SUPABASE_SERVICE_ROLE_KEY and honors x-user-id", async () => {
  const prevServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  try {
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "real-super-secret-service-key");

    const req = new Request("http://localhost/test", {
      method: "POST",
      headers: {
        Authorization: "Bearer real-super-secret-service-key",
        "x-user-id": "operator-123",
      },
    });

    const session = await requireAuth(req);
    assertEquals(session.userId, "operator-123");
    assertEquals(session.email, "service_role@supabase");
  } finally {
    if (prevServiceKey !== undefined) Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", prevServiceKey);
    else Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  }
});

Deno.test("requireAuth: accepts configured SUPABASE_SECRET_KEYS entry", async () => {
  const prevServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const prevSecretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  try {
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "legacy-key");
    Deno.env.set("SUPABASE_SECRET_KEYS", "sb_secret_rotated_key_123");

    const req = new Request("http://localhost/test", {
      method: "POST",
      headers: {
        Authorization: "Bearer sb_secret_rotated_key_123",
      },
    });

    const session = await requireAuth(req);
    assertEquals(session.userId, "system");
    assertEquals(session.email, "service_role@supabase");
  } finally {
    if (prevServiceKey !== undefined) Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", prevServiceKey);
    else Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    if (prevSecretKeys !== undefined) Deno.env.set("SUPABASE_SECRET_KEYS", prevSecretKeys);
    else Deno.env.delete("SUPABASE_SECRET_KEYS");
  }
});

Deno.test("requireAuth: accepts legacy service_role JWT verified by GoTrue admin endpoint when env key differs", async () => {
  const prevServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const prevSecretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const prevUrl = Deno.env.get("SUPABASE_URL");
  const prevAnon = Deno.env.get("SUPABASE_ANON_KEY");
  const origFetch = globalThis.fetch;

  try {
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_different_runtime_key");
    Deno.env.delete("SUPABASE_SECRET_KEYS");
    Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
    Deno.env.set("SUPABASE_ANON_KEY", "anon-key");

    const legacyJwt = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.valid-sig";
    let calledAdminUrl = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calledAdminUrl = url;
      if (url.endsWith("/auth/v1/admin/users?per_page=1")) {
        return new Response(JSON.stringify({ users: [] }), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const req = new Request("http://localhost/test", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${legacyJwt}`,
        "x-user-id": "operator-456",
      },
    });

    const session = await requireAuth(req);
    assertEquals(calledAdminUrl, "https://example.supabase.co/auth/v1/admin/users?per_page=1");
    assertEquals(session.userId, "operator-456");
    assertEquals(session.email, "service_role@supabase");
  } finally {
    globalThis.fetch = origFetch;
    if (prevServiceKey !== undefined) Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", prevServiceKey);
    else Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    if (prevSecretKeys !== undefined) Deno.env.set("SUPABASE_SECRET_KEYS", prevSecretKeys);
    else Deno.env.delete("SUPABASE_SECRET_KEYS");
    if (prevUrl !== undefined) Deno.env.set("SUPABASE_URL", prevUrl);
    else Deno.env.delete("SUPABASE_URL");
    if (prevAnon !== undefined) Deno.env.set("SUPABASE_ANON_KEY", prevAnon);
    else Deno.env.delete("SUPABASE_ANON_KEY");
  }
});

Deno.test("requireAuth: rejects forged JWT even when SUPABASE_URL is set and GoTrue admin returns 401", async () => {
  const prevServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const prevSecretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const prevUrl = Deno.env.get("SUPABASE_URL");
  const prevAnon = Deno.env.get("SUPABASE_ANON_KEY");
  const origFetch = globalThis.fetch;

  try {
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_different_runtime_key");
    Deno.env.delete("SUPABASE_SECRET_KEYS");
    Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
    Deno.env.set("SUPABASE_ANON_KEY", "anon-key");

    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({ error: "invalid jwt" }), { status: 401 });
    }) as typeof fetch;

    const forgedToken = buildUnsignedServiceRoleToken();
    const req = new Request("http://localhost/test", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${forgedToken}`,
        "x-user-id": "victim-user-id",
      },
    });

    await assertRejects(() => requireAuth(req), AuthError);
  } finally {
    globalThis.fetch = origFetch;
    if (prevServiceKey !== undefined) Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", prevServiceKey);
    else Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    if (prevSecretKeys !== undefined) Deno.env.set("SUPABASE_SECRET_KEYS", prevSecretKeys);
    else Deno.env.delete("SUPABASE_SECRET_KEYS");
    if (prevUrl !== undefined) Deno.env.set("SUPABASE_URL", prevUrl);
    else Deno.env.delete("SUPABASE_URL");
    if (prevAnon !== undefined) Deno.env.set("SUPABASE_ANON_KEY", prevAnon);
    else Deno.env.delete("SUPABASE_ANON_KEY");
  }
});
