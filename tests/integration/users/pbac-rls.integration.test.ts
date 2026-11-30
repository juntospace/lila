import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const ANON_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

describe("PBAC database schema & RLS enforcement (local Supabase)", () => {
  const adminDb = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  it("enforces atomic permissions in real time via RLS and reflects role/status updates immediately", async () => {
    const suffix = Date.now().toString(36);
    const testEmail = `pbac.test.${suffix}@somosjunto.com`;
    const testPassword = "TestPassword123!";
    const customSlug = `consultor_test_${suffix}`;

    let createdUserId: string | null = null;
    let createdRoleId: string | null = null;

    try {
      // 1. Create a custom role with ONLY portfolio:view
      const { data: role, error: roleErr } = await adminDb
        .from("roles")
        .insert({
          slug: customSlug,
          label: "Consultor Junta Test",
          description: "Solo lectura de cartera",
          is_system: false,
        })
        .select("id")
        .single();

      expect(roleErr).toBeNull();
      expect(role?.id).toBeTruthy();
      createdRoleId = role!.id;

      const { error: rpErr } = await adminDb.from("role_permissions").insert({
        role_id: createdRoleId,
        permission_key: "portfolio:view",
      });
      expect(rpErr).toBeNull();

      // 2. Pre-provision user in auth.users + user_profiles + user_roles
      const { data: authCreated, error: authErr } =
        await adminDb.auth.admin.createUser({
          email: testEmail,
          password: testPassword,
          email_confirm: true,
          user_metadata: {
            first_name: "Ana",
            last_name: "Prueba",
            full_name: "Ana Prueba",
          },
        });

      expect(authErr).toBeNull();
      createdUserId = authCreated.user!.id;

      // Verify O(1) helper resolves existing auth user by email
      const { data: resolvedAuthId, error: rpcLookupErr } = await adminDb.rpc(
        "get_auth_user_id_by_email",
        { p_email: testEmail.toUpperCase() },
      );
      expect(rpcLookupErr).toBeNull();
      expect(resolvedAuthId).toBe(createdUserId);

      const { error: profileErr } = await adminDb.from("user_profiles").insert({
        id: createdUserId,
        email: testEmail,
        first_name: "Ana",
        last_name: "Prueba",
        role: "agent",
        status: "active",
      });
      expect(profileErr).toBeNull();

      const { error: urErr } = await adminDb.from("user_roles").insert({
        user_id: createdUserId,
        role_id: createdRoleId,
      });
      expect(urErr).toBeNull();

      // 3. Sign in as the newly provisioned user (authenticated client subject to RLS)
      const userClient = createClient(SUPABASE_URL, ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: signInErr } = await userClient.auth.signInWithPassword({
        email: testEmail,
        password: testPassword,
      });
      expect(signInErr).toBeNull();

      // 4. Verify real-time RLS permission evaluation
      const [pView, pWrite, rView, uManage] = await Promise.all([
        userClient.rpc("has_permission", {
          required_permission: "portfolio:view",
        }),
        userClient.rpc("has_permission", {
          required_permission: "portfolio:write",
        }),
        userClient.rpc("has_permission", {
          required_permission: "recon:view",
        }),
        userClient.rpc("has_permission", {
          required_permission: "users:manage",
        }),
      ]);

      expect(pView.data).toBe(true);
      expect(pWrite.data).toBe(false);
      expect(rView.data).toBe(false);
      expect(uManage.data).toBe(false);

      // bank_accounts SELECT requires recon:view -> should return 0 rows
      const { data: accountsBefore } = await userClient
        .from("bank_accounts")
        .select("id");
      expect(accountsBefore).toEqual([]);

      // 5. Grant recon:view to the role -> takes effect immediately without new JWT
      await adminDb.from("role_permissions").insert({
        role_id: createdRoleId,
        permission_key: "recon:view",
      });

      const { data: accountsAfter } = await userClient
        .from("bank_accounts")
        .select("id");
      expect((accountsAfter ?? []).length).toBeGreaterThan(0);

      // 6. Disable user -> revokes all permissions immediately
      await adminDb
        .from("user_profiles")
        .update({ status: "disabled" })
        .eq("id", createdUserId);

      const { data: afterDisable } = await userClient.rpc("has_permission", {
        required_permission: "portfolio:view",
      });
      expect(afterDisable).toBe(false);
    } finally {
      if (createdUserId) {
        await adminDb.from("user_roles").delete().eq("user_id", createdUserId);
        await adminDb.from("user_profiles").delete().eq("id", createdUserId);
        await adminDb.auth.admin.deleteUser(createdUserId);
      }
      if (createdRoleId) {
        await adminDb.from("roles").delete().eq("id", createdRoleId);
      }
    }
  });
});
