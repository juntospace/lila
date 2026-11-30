import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  requirePermissionMock,
  createServiceClientMock,
  sendWelcomeEmailMock,
  revalidatePathMock,
  headersMock,
  serverEnvMock,
} = vi.hoisted(() => ({
  requirePermissionMock: vi.fn(),
  createServiceClientMock: vi.fn(),
  sendWelcomeEmailMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  headersMock: vi.fn(),
  serverEnvMock: vi.fn(),
}));

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: requirePermissionMock,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServiceClient: createServiceClientMock,
}));

vi.mock("@/lib/notifications/email", () => ({
  sendOperatorWelcomeEmail: sendWelcomeEmailMock,
}));

vi.mock("next/cache", () => ({
  revalidatePath: revalidatePathMock,
}));

vi.mock("next/headers", () => ({
  headers: headersMock,
}));

vi.mock("@/lib/env", () => ({
  serverEnv: serverEnvMock,
}));

import {
  createOperatorAction,
  deleteRoleAction,
  toggleOperatorStatusAction,
} from "@/app/users/actions";

const ADMIN_SESSION = {
  userId: "00000000-0000-0000-0000-000000000001",
  email: "admin@somosjunto.com",
  profile: { full_name: "Admin User" },
  permissions: ["users:view", "users:manage", "roles:manage"],
  roleLabels: ["Administrador"],
};

const ROLE_UUID = "11111111-1111-4111-8111-111111111111";
const NEW_USER_UUID = "22222222-2222-4222-8222-222222222222";

describe("app/users/actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePermissionMock.mockResolvedValue(ADMIN_SESSION);
    headersMock.mockResolvedValue(
      new Headers({ host: "localhost:3000", "x-forwarded-proto": "http" }),
    );
    serverEnvMock.mockReturnValue({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      APP_BASE_URL: "https://lila.somosjunto.com",
    });
  });

  it("rejects invalid form inputs with field errors before touching DB", async () => {
    const fd = new FormData();
    fd.set("first_name", "A");
    fd.set("last_name", "");
    fd.set("email", "not-an-email");
    fd.set("role_id", "bad-uuid");

    const res = await createOperatorAction({ status: "idle" }, fd);

    expect(requirePermissionMock).toHaveBeenCalledWith("users:manage");
    expect(res.status).toBe("error");
    expect(res.fieldErrors?.first_name).toBeTruthy();
    expect(res.fieldErrors?.last_name).toBeTruthy();
    expect(res.fieldErrors?.email).toBeTruthy();
    expect(res.fieldErrors?.role_id).toBeTruthy();
    expect(createServiceClientMock).not.toHaveBeenCalled();
  });

  it("creates user, assigns role, audits, and sends welcome email on happy path", async () => {
    const upsertAllowlist = vi.fn().mockResolvedValue({ error: null });
    const insertProfile = vi.fn().mockResolvedValue({ error: null });
    const updateProfile = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null }),
    });
    const insertUserRole = vi.fn().mockResolvedValue({ error: null });
    const insertAudit = vi.fn().mockResolvedValue({ error: null });

    const adminDb = {
      auth: {
        admin: {
          createUser: vi.fn().mockResolvedValue({
            data: { user: { id: NEW_USER_UUID } },
            error: null,
          }),
        },
      },
      from: vi.fn((table: string) => {
        if (table === "roles") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: ROLE_UUID,
                    slug: "loan_officer",
                    label: "Oficial de Operaciones",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "user_profiles") {
          return {
            select: () => ({
              ilike: () => ({
                maybeSingle: vi
                  .fn()
                  .mockResolvedValue({ data: null, error: null }),
              }),
            }),
            insert: insertProfile,
            update: updateProfile,
          };
        }
        if (table === "operator_allowlist") {
          return { upsert: upsertAllowlist };
        }
        if (table === "user_roles") {
          return { insert: insertUserRole };
        }
        if (table === "audit_events") {
          return { insert: insertAudit };
        }
        throw new Error(`Unexpected table ${table}`);
      }),
    };

    createServiceClientMock.mockReturnValue(adminDb);
    sendWelcomeEmailMock.mockResolvedValue({
      delivered: true,
      providerId: "re_1",
    });

    const fd = new FormData();
    fd.set("first_name", "María");
    fd.set("last_name", "Gómez");
    fd.set("email", "Maria@SomosJunto.com");
    fd.set("role_id", ROLE_UUID);

    const res = await createOperatorAction({ status: "idle" }, fd);

    expect(res.status).toBe("success");
    expect(res.warning).toBeUndefined();
    expect(adminDb.auth.admin.createUser).toHaveBeenCalledWith({
      email: "maria@somosjunto.com",
      email_confirm: true,
      user_metadata: {
        first_name: "María",
        last_name: "Gómez",
        full_name: "María Gómez",
      },
    });
    expect(insertProfile).toHaveBeenCalledOnce();
    expect(insertUserRole).toHaveBeenCalledWith({
      user_id: NEW_USER_UUID,
      role_id: ROLE_UUID,
      assigned_by: ADMIN_SESSION.userId,
    });
    expect(insertAudit).toHaveBeenCalledOnce();
    expect(sendWelcomeEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "maria@somosjunto.com",
        firstName: "María",
        lastName: "Gómez",
        roleLabel: "Oficial de Operaciones",
        loginUrl: "https://lila.somosjunto.com/login",
      }),
    );
    expect(revalidatePathMock).toHaveBeenCalledWith("/users");
  });

  it("blocks self-deactivation", async () => {
    const res = await toggleOperatorStatusAction(
      ADMIN_SESSION.userId,
      "disabled",
    );
    expect(res.ok).toBe(false);
    expect(res.message).toContain("propia cuenta");
  });

  it("blocks deleting a system role", async () => {
    createServiceClientMock.mockReturnValue({
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            maybeSingle: vi.fn().mockResolvedValue({
              data: { id: ROLE_UUID, label: "Administrador", is_system: true },
              error: null,
            }),
          }),
        }),
      })),
    });

    const res = await deleteRoleAction(ROLE_UUID);
    expect(requirePermissionMock).toHaveBeenCalledWith("roles:manage");
    expect(res.ok).toBe(false);
    expect(res.message).toContain("sistema");
  });
});
