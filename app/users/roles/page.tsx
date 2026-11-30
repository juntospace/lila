import {
  RoleManager,
  type RoleWithPermissions,
} from "@/app/users/roles/role-manager";
import { UsersNavTabs } from "@/app/users/users-nav-tabs";
import { OperatorShell } from "@/components/patterns/OperatorShell";
import {
  hasSessionPermission,
  requirePermission,
} from "@/lib/auth/guard";
import {
  normalizePermissionKeys,
  PERMISSION_KEYS,
} from "@/lib/auth/permissions";
import { createSupabaseServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function RolesPage() {
  const session = await requirePermission("roles:manage");

  const canViewUsers =
    hasSessionPermission(session, "users:view") ||
    hasSessionPermission(session, "users:manage");

  let roles: RoleWithPermissions[] = [];

  if (process.env.LILA_PREVIEW_MODE === "1") {
    roles = [
      {
        id: "preview-admin",
        slug: "admin",
        label: "Administrador",
        description: "Acceso total al sistema.",
        is_system: true,
        permissions: [...PERMISSION_KEYS],
        user_count: 1,
      },
    ];
  } else {
    const adminDb = createSupabaseServiceClient();
    const [{ data: roleRows }, { data: userRoleRows }] = await Promise.all([
      adminDb
        .from("roles")
        .select("id, slug, label, description, is_system, role_permissions(permission_key)")
        .order("is_system", { ascending: false })
        .order("label", { ascending: true }),
      adminDb.from("user_roles").select("role_id"),
    ]);

    const countByRoleId = new Map<string, number>();
    for (const ur of userRoleRows ?? []) {
      countByRoleId.set(ur.role_id, (countByRoleId.get(ur.role_id) ?? 0) + 1);
    }

    roles = (roleRows ?? []).map((r) => {
      const rpList = (r.role_permissions ?? []) as Array<{
        permission_key: string;
      }>;
      return {
        id: r.id,
        slug: r.slug,
        label: r.label,
        description: r.description,
        is_system: r.is_system,
        permissions: normalizePermissionKeys(
          rpList.map((rp) => rp.permission_key),
        ),
        user_count: countByRoleId.get(r.id) ?? 0,
      };
    });
  }

  return (
    <OperatorShell session={session}>
      <header className="mb-6">
        <p className="text-sm text-fg-muted">Administración</p>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-fg">
          Roles y Permisos
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-fg-muted">
          Define etiquetas de roles agrupando permisos atómicos. El acceso a cada función de LILA se controla siempre mediante permisos.
        </p>
      </header>

      <UsersNavTabs canViewUsers={canViewUsers} canManageRoles={true} />

      <RoleManager roles={roles} />
    </OperatorShell>
  );
}
