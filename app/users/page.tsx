import { redirect } from "next/navigation";

import { AddUserForm, type RoleOption } from "@/app/users/add-user-form";
import { UsersNavTabs } from "@/app/users/users-nav-tabs";
import { UsersTable, type OperatorListItem } from "@/app/users/users-table";
import { OperatorShell } from "@/components/patterns/OperatorShell";
import {
  Card,
  CardBody,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/Card";
import {
  hasSessionPermission,
  requireAnyPermission,
} from "@/lib/auth/guard";
import { createSupabaseServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type RoleJoin = {
  role_id: string;
  roles: { id: string; label: string } | Array<{ id: string; label: string }> | null;
};

export default async function UsersPage() {
  const session = await requireAnyPermission([
    "users:view",
    "users:manage",
    "roles:manage",
  ]);

  const canViewUsers =
    hasSessionPermission(session, "users:view") ||
    hasSessionPermission(session, "users:manage");
  const canManageUsers = hasSessionPermission(session, "users:manage");
  const canManageRoles = hasSessionPermission(session, "roles:manage");

  if (!canViewUsers && canManageRoles) {
    redirect("/users/roles");
  }

  let roles: RoleOption[] = [];
  let users: OperatorListItem[] = [];

  if (process.env.LILA_PREVIEW_MODE === "1") {
    roles = [
      { id: "preview-admin", label: "Administrador", description: "Acceso total" },
      { id: "preview-agent", label: "Agente", description: "Solo lectura" },
    ];
    users = [
      {
        id: session.userId,
        email: session.email,
        first_name: session.profile.first_name,
        last_name: session.profile.last_name,
        full_name: session.profile.full_name,
        status: session.profile.status,
        role_id: "preview-admin",
        role_label: "Administrador",
        first_login_at: session.profile.first_login_at,
        welcome_email_sent_at: null,
        created_at: session.profile.created_at,
      },
    ];
  } else {
    const adminDb = createSupabaseServiceClient();

    const [{ data: roleRows }, { data: profileRows }, { data: userRoleRows }] =
      await Promise.all([
        adminDb
          .from("roles")
          .select("id, slug, label, description")
          .order("is_system", { ascending: false })
          .order("label", { ascending: true }),
        adminDb
          .from("user_profiles")
          .select(
            "id, email, first_name, last_name, full_name, status, first_login_at, welcome_email_sent_at, created_at",
          )
          .order("created_at", { ascending: false }),
        adminDb.from("user_roles").select("user_id, role_id, roles(id, label)"),
      ]);

    roles = (roleRows ?? []).map((r) => ({
      id: r.id,
      label: r.label,
      description: r.description,
    }));

    const roleByUserId = new Map<string, { id: string; label: string }>();
    for (const row of (userRoleRows ?? []) as unknown as Array<
      RoleJoin & { user_id: string }
    >) {
      if (roleByUserId.has(row.user_id)) continue;
      const joined = Array.isArray(row.roles) ? row.roles[0] : row.roles;
      if (joined) {
        roleByUserId.set(row.user_id, { id: joined.id, label: joined.label });
      }
    }

    users = (profileRows ?? []).map((p) => {
      const assigned = roleByUserId.get(p.id);
      return {
        id: p.id,
        email: p.email,
        first_name: p.first_name,
        last_name: p.last_name,
        full_name: p.full_name,
        status: p.status,
        role_id: assigned?.id ?? null,
        role_label: assigned?.label ?? "Sin rol",
        first_login_at: p.first_login_at,
        welcome_email_sent_at: p.welcome_email_sent_at,
        created_at: p.created_at,
      };
    });
  }

  // Default dropdown selection prefers a non-admin operational role if available
  const defaultRoleId =
    roles.find((r) => r.label.toLowerCase() === "agente")?.id ??
    roles[roles.length - 1]?.id ??
    roles[0]?.id ??
    "";

  return (
    <OperatorShell session={session}>
      <header className="mb-6">
        <p className="text-sm text-fg-muted">Administración</p>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-fg">
          Usuarios y Accesos
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-fg-muted">
          Agrega operadores autorizados para iniciar sesión con Google y administra sus permisos a través de roles.
        </p>
      </header>

      <UsersNavTabs
        canViewUsers={canViewUsers}
        canManageRoles={canManageRoles}
      />

      <div className="space-y-8">
        {canManageUsers && roles.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle id="add-user-heading">Agregar usuario</CardTitle>
              <CardDescription>
                El correo quedará habilitado de inmediato para iniciar sesión con Google y recibirá una notificación automática.
              </CardDescription>
            </CardHeader>
            <CardBody>
              <AddUserForm roles={roles} defaultRoleId={defaultRoleId} />
            </CardBody>
          </Card>
        ) : null}

        <section aria-labelledby="directory-section-title" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2
              id="directory-section-title"
              className="text-base font-semibold text-fg"
            >
              Usuarios registrados ({users.length})
            </h2>
            <span className="text-xs text-fg-subtle">
              Los cambios de rol y estado aplican de forma inmediata.
            </span>
          </div>

          <UsersTable
            users={users}
            roles={roles}
            currentUserId={session.userId}
            canManageUsers={canManageUsers}
          />
        </section>
      </div>
    </OperatorShell>
  );
}
