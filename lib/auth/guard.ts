import { redirect } from "next/navigation";

import {
  hasAnyPermission,
  hasPermission,
  normalizePermissionKeys,
  type PermissionKey,
} from "@/lib/auth/permissions";
import {
  createSupabaseServerClient,
  createSupabaseServiceClient,
} from "@/lib/supabase/server";
import {
  DEFAULT_NOTIFICATION_PREFS,
  type NotificationPrefs,
  type UserProfileRow,
} from "@/lib/supabase/types";

export type OperatorSession = {
  userId: string;
  email: string;
  profile: UserProfileRow;
  /** Atomic permissions granted through the user's assigned roles. */
  permissions: PermissionKey[];
  /** Human-readable role labels strictly for UI display — never for access checks. */
  roleLabels: string[];
};

function narrowPrefs(value: unknown): NotificationPrefs {
  // Defensive: if a row predates a key, fall back to the current default.
  const v = (value ?? {}) as Partial<NotificationPrefs>;
  return { ...DEFAULT_NOTIFICATION_PREFS, ...v };
}

function splitFullName(fullName: string | null | undefined): {
  firstName: string | null;
  lastName: string | null;
} {
  const trimmed = (fullName ?? "").trim();
  if (!trimmed) return { firstName: null, lastName: null };
  const idx = trimmed.indexOf(" ");
  if (idx === -1) return { firstName: trimmed, lastName: null };
  return {
    firstName: trimmed.slice(0, idx).trim() || null,
    lastName: trimmed.slice(idx + 1).trim() || null,
  };
}

type UserRoleJoinRow = {
  roles:
    | {
        label: string;
        role_permissions: Array<{ permission_key: string }> | null;
      }
    | Array<{
        label: string;
        role_permissions: Array<{ permission_key: string }> | null;
      }>
    | null;
};

/**
 * Guard for any operator-only page. Redirects to /login if not authenticated,
 * or to /login?error=not_allowlisted if the user is signed in but not authorized.
 * Resolves effective atomic permissions in real time from `user_roles -> role_permissions`.
 */
export async function requireOperator(): Promise<OperatorSession> {
  const { isPreviewMode, PREVIEW_SESSION } = await import("@/lib/preview");
  if (isPreviewMode()) {
    return PREVIEW_SESSION;
  }

  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email) {
    redirect("/login");
  }

  const adminDb = createSupabaseServiceClient();

  let { data: profile } = await adminDb
    .from("user_profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile) {
    // Fallback for seeded / legacy allowlisted operators signing in for the first time
    const { data: allowEntry } = await adminDb
      .from("operator_allowlist")
      .select("role, role_id, first_name, last_name")
      .eq("email", user.email.trim().toLowerCase())
      .maybeSingle();

    if (!allowEntry) {
      await supabase.auth.signOut();
      redirect("/login?error=not_allowlisted");
    }

    const metaFullName =
      (user.user_metadata?.full_name as string | undefined) ?? null;
    const fromMeta = splitFullName(metaFullName);
    const firstName = allowEntry.first_name ?? fromMeta.firstName;
    const lastName = allowEntry.last_name ?? fromMeta.lastName;
    const fullName =
      [firstName, lastName].filter(Boolean).join(" ").trim() || metaFullName;

    const nowIso = new Date().toISOString();
    const { data: created, error } = await adminDb
      .from("user_profiles")
      .insert({
        id: user.id,
        email: user.email.toLowerCase(),
        first_name: firstName,
        last_name: lastName,
        full_name: fullName,
        role: allowEntry.role,
        notification_prefs: DEFAULT_NOTIFICATION_PREFS,
        first_login_at: nowIso,
      })
      .select("*")
      .single();

    if (error || !created) {
      await supabase.auth.signOut();
      redirect("/login?error=not_allowlisted");
    }

    // Link PBAC role from allowlist role_id (or matching slug)
    let resolvedRoleId = allowEntry.role_id;
    if (!resolvedRoleId) {
      const { data: roleRow } = await adminDb
        .from("roles")
        .select("id")
        .eq("slug", allowEntry.role)
        .maybeSingle();
      resolvedRoleId = roleRow?.id ?? null;
    }

    if (resolvedRoleId) {
      await adminDb.from("user_roles").upsert(
        {
          user_id: user.id,
          role_id: resolvedRoleId,
        },
        { onConflict: "user_id,role_id" },
      );
    }

    profile = created;
  } else if (!profile.first_login_at) {
    // Record first authenticated sign-in for pre-provisioned operators
    const nowIso = new Date().toISOString();
    const { data: updated } = await adminDb
      .from("user_profiles")
      .update({ first_login_at: nowIso })
      .eq("id", user.id)
      .select("*")
      .maybeSingle();
    if (updated) {
      profile = updated;
    }
  }

  if (profile.status === "disabled") {
    await supabase.auth.signOut();
    redirect("/login?error=disabled");
  }

  // Resolve effective atomic permissions and display role labels
  const { data: roleRows } = await adminDb
    .from("user_roles")
    .select("roles(label, role_permissions(permission_key))")
    .eq("user_id", user.id);

  const rawPermissionKeys: string[] = [];
  const roleLabels: string[] = [];

  for (const row of (roleRows ?? []) as unknown as UserRoleJoinRow[]) {
    const roleList = Array.isArray(row.roles)
      ? row.roles
      : row.roles
        ? [row.roles]
        : [];
    for (const r of roleList) {
      if (r.label) roleLabels.push(r.label);
      for (const rp of r.role_permissions ?? []) {
        rawPermissionKeys.push(rp.permission_key);
      }
    }
  }

  return {
    userId: user.id,
    email: user.email,
    profile: {
      ...profile,
      notification_prefs: narrowPrefs(profile.notification_prefs),
    },
    permissions: normalizePermissionKeys(rawPermissionKeys),
    roleLabels,
  };
}

/**
 * Checks whether an already-loaded session grants a specific atomic permission.
 */
export function hasSessionPermission(
  session: Pick<OperatorSession, "permissions">,
  permission: PermissionKey,
): boolean {
  return hasPermission(session.permissions, permission);
}

/**
 * Checks whether an already-loaded session grants at least one of the listed permissions.
 */
export function hasAnySessionPermission(
  session: Pick<OperatorSession, "permissions">,
  permissions: readonly PermissionKey[],
): boolean {
  return hasAnyPermission(session.permissions, permissions);
}

/**
 * Canonical permission guard for Server Components, Server Actions, and Route Handlers.
 * Never checks role names — strictly validates atomic permissions.
 */
export async function requirePermission(
  permission: PermissionKey,
): Promise<OperatorSession> {
  const session = await requireOperator();
  if (!hasPermission(session.permissions, permission)) {
    redirect("/?error=insufficient_permission");
  }
  return session;
}

/**
 * Guard requiring at least one of the specified atomic permissions.
 */
export async function requireAnyPermission(
  permissions: readonly PermissionKey[],
): Promise<OperatorSession> {
  const session = await requireOperator();
  if (!hasAnyPermission(session.permissions, permissions)) {
    redirect("/?error=insufficient_permission");
  }
  return session;
}
