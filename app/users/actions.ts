"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { requirePermission } from "@/lib/auth/guard";
import {
  isPermissionKey,
  normalizePermissionKeys,
  SYSTEM_ADMIN_REQUIRED_PERMISSIONS,
  type PermissionKey,
} from "@/lib/auth/permissions";
import { serverEnv } from "@/lib/env";
import { sendOperatorWelcomeEmail } from "@/lib/notifications/email";
import { createSupabaseServiceClient } from "@/lib/supabase/server";
import {
  DEFAULT_NOTIFICATION_PREFS,
  type OperatorRole,
} from "@/lib/supabase/types";

const UuidField = (message: string) => z.guid({ error: message });

const CreateOperatorSchema = z.object({
  first_name: z
    .string()
    .trim()
    .min(2, "Ingresa el nombre (mínimo 2 caracteres).")
    .max(80, "El nombre es demasiado largo."),
  last_name: z
    .string()
    .trim()
    .min(2, "Ingresa el apellido (mínimo 2 caracteres).")
    .max(80, "El apellido es demasiado largo."),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Ingresa un correo electrónico válido.")
    .max(160, "El correo es demasiado largo."),
  role_id: UuidField("Selecciona un rol válido."),
});

export type CreateOperatorState = {
  status: "idle" | "success" | "error";
  message?: string;
  warning?: string;
  fieldErrors?: Partial<
    Record<"first_name" | "last_name" | "email" | "role_id", string>
  >;
};

const UpdateOperatorRoleSchema = z.object({
  user_id: UuidField("Usuario inválido."),
  role_id: UuidField("Selecciona un rol válido."),
});

const ToggleStatusSchema = z.object({
  user_id: UuidField("Usuario inválido."),
  next_status: z.enum(["active", "disabled"]),
});

const SaveRoleSchema = z.object({
  role_id: z.guid().optional().or(z.literal("")),
  label: z
    .string()
    .trim()
    .min(2, "El nombre del rol debe tener al menos 2 caracteres.")
    .max(60, "El nombre del rol es demasiado largo."),
  description: z
    .string()
    .trim()
    .max(240, "La descripción es demasiado larga.")
    .optional()
    .default(""),
  permissions: z
    .array(z.string())
    .min(1, "Selecciona al menos un permiso para el rol."),
});

export type RoleActionState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Partial<Record<"label" | "description" | "permissions", string>>;
};

export type SimpleActionResult = {
  ok: boolean;
  message: string;
};

const LEGACY_ENUM_SLUGS = new Set<OperatorRole>([
  "agent",
  "loan_officer",
  "risk_analyst",
  "admin",
]);

function toLegacyRoleEnum(slug: string): OperatorRole {
  if (LEGACY_ENUM_SLUGS.has(slug as OperatorRole)) {
    return slug as OperatorRole;
  }
  return "agent";
}

function slugifyRoleLabel(label: string): string {
  const base = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return base || `rol_${Date.now()}`;
}

async function resolveLoginUrl(): Promise<string> {
  const env = serverEnv();
  if (env.APP_BASE_URL) {
    return `${env.APP_BASE_URL.replace(/\/$/, "")}/login`;
  }
  const h = await headers();
  const origin = h.get("origin");
  if (origin) {
    return `${origin.replace(/\/$/, "")}/login`;
  }
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto =
    h.get("x-forwarded-proto") ??
    (process.env.NODE_ENV === "production" ? "https" : "http");
  if (host) {
    return `${proto}://${host}/login`;
  }
  const vercelUrl =
    process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
  if (vercelUrl) {
    const clean = vercelUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
    return `https://${clean}/login`;
  }
  return "http://localhost:3000/login";
}

/**
 * Adds a new operator to LILA:
 *   1. Pre-provisions (or links) the email in `auth.users` with `email_confirm: true`
 *      so Google OAuth works immediately without an extra confirmation step.
 *   2. Creates `operator_allowlist`, `user_profiles`, and `user_roles`.
 *   3. Logs an audit event and sends a transactional welcome email via Resend.
 */
export async function createOperatorAction(
  _prev: CreateOperatorState,
  formData: FormData,
): Promise<CreateOperatorState> {
  const session = await requirePermission("users:manage");

  const parsed = CreateOperatorSchema.safeParse({
    first_name: formData.get("first_name") ?? "",
    last_name: formData.get("last_name") ?? "",
    email: formData.get("email") ?? "",
    role_id: formData.get("role_id") ?? "",
  });

  if (!parsed.success) {
    const fieldErrors: CreateOperatorState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof NonNullable<
        CreateOperatorState["fieldErrors"]
      >;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return {
      status: "error",
      message: "Revisa los campos marcados antes de continuar.",
      fieldErrors,
    };
  }

  if (process.env.LILA_PREVIEW_MODE === "1") {
    return {
      status: "success",
      message: "Modo vista previa — usuario simulado (sin persistencia).",
    };
  }

  const { first_name, last_name, email, role_id } = parsed.data;
  const full_name = `${first_name} ${last_name}`.trim();
  const adminDb = createSupabaseServiceClient();

  // 1. Validate target role exists & enforce no-escalation unless caller has roles:manage
  const { data: roleRow, error: roleError } = await adminDb
    .from("roles")
    .select("id, slug, label, role_permissions(permission_key)")
    .eq("id", role_id)
    .maybeSingle();

  if (roleError || !roleRow) {
    return {
      status: "error",
      message: "El rol seleccionado no existe.",
      fieldErrors: { role_id: "Selecciona un rol válido." },
    };
  }

  if (!session.permissions.includes("roles:manage")) {
    const targetPerms = (roleRow.role_permissions ?? []).map(
      (rp: { permission_key: string }) => rp.permission_key,
    );
    const hasEscalation = targetPerms.some(
      (perm) => !session.permissions.includes(perm as typeof session.permissions[number]),
    );
    if (hasEscalation) {
      return {
        status: "error",
        message: "No tienes permiso para asignar un rol con más privilegios que los tuyos.",
        fieldErrors: { role_id: "Rol fuera de tu alcance de permisos." },
      };
    }
  }

  const normalizedEmail = email.trim().toLowerCase();

  // 2. Reject duplicate active/existing operator profiles
  const { data: existingProfile } = await adminDb
    .from("user_profiles")
    .select("id")
    .eq("email", normalizedEmail)
    .maybeSingle();

  if (existingProfile) {
    return {
      status: "error",
      message: "Este correo ya está registrado en LILA.",
      fieldErrors: { email: "Ya existe un usuario con este correo." },
    };
  }

  // 3. Pre-provision or link existing auth.users record (e.g. prior bounced OAuth)
  let authUserId: string | null = null;
  const { data: createdAuth, error: createAuthError } =
    await adminDb.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: {
        first_name,
        last_name,
        full_name,
      },
    });

  if (createdAuth?.user?.id) {
    authUserId = createdAuth.user.id;
  } else {
    // Check if the user already exists in auth.users from a prior un-allowlisted Google login attempt
    const { data: existingAuthId } = await adminDb.rpc(
      "get_auth_user_id_by_email",
      { p_email: email },
    );

    if (typeof existingAuthId === "string" && existingAuthId.length > 0) {
      authUserId = existingAuthId;
      await adminDb.auth.admin.updateUserById(authUserId, {
        email_confirm: true,
        user_metadata: {
          first_name,
          last_name,
          full_name,
        },
      });
    } else {
      return {
        status: "error",
        message: `No se pudo crear la cuenta de autenticación: ${createAuthError?.message ?? "error desconocido"}`,
      };
    }
  }

  const nowIso = new Date().toISOString();
  const legacyRole = toLegacyRoleEnum(roleRow.slug);

  // 4. Upsert operator_allowlist for defense-in-depth compatibility
  const { error: allowlistError } = await adminDb
    .from("operator_allowlist")
    .upsert(
      {
        email,
        first_name,
        last_name,
        role: legacyRole,
        role_id: roleRow.id,
        invited_by: session.userId,
      },
      { onConflict: "email" },
    );

  if (allowlistError) {
    return {
      status: "error",
      message: `No se pudo autorizar el correo en la lista de acceso: ${allowlistError.message}`,
    };
  }

  // 5. Create user_profiles row
  const { error: profileError } = await adminDb.from("user_profiles").insert({
    id: authUserId,
    email,
    first_name,
    last_name,
    full_name,
    role: legacyRole,
    language: "es",
    status: "active",
    notification_prefs: DEFAULT_NOTIFICATION_PREFS,
    invited_by: session.userId,
    invited_at: nowIso,
  });

  if (profileError) {
    return {
      status: "error",
      message: `No se pudo crear el perfil de usuario: ${profileError.message}`,
    };
  }

  // 6. Assign PBAC role
  const { error: userRoleError } = await adminDb.from("user_roles").insert({
    user_id: authUserId,
    role_id: roleRow.id,
    assigned_by: session.userId,
  });

  if (userRoleError) {
    return {
      status: "error",
      message: `El perfil se creó pero falló la asignación del rol: ${userRoleError.message}`,
    };
  }

  // 7. Write audit trail
  await adminDb.from("audit_events").insert({
    actor_id: session.userId,
    table_name: "user_profiles",
    record_id: authUserId,
    action: "operator.created",
    new_data: {
      email,
      first_name,
      last_name,
      role_id: roleRow.id,
      role_label: roleRow.label,
    },
  });

  // 8. Send welcome notification email via Resend
  const loginUrl = await resolveLoginUrl();
  const inviterName =
    session.profile.full_name?.trim() || session.email.split("@")[0];

  const emailResult = await sendOperatorWelcomeEmail({
    to: email,
    firstName: first_name,
    lastName: last_name,
    roleLabel: roleRow.label,
    invitedByName: inviterName,
    loginUrl,
  });

  if (emailResult.delivered) {
    await adminDb
      .from("user_profiles")
      .update({ welcome_email_sent_at: new Date().toISOString() })
      .eq("id", authUserId);
  }

  revalidatePath("/users");

  if (emailResult.delivered) {
    return {
      status: "success",
      message: `${full_name} fue agregado con el rol "${roleRow.label}". Ya puede iniciar sesión con Google y se envió su correo de notificación.`,
    };
  }

  if (emailResult.skippedReason === "missing_api_key") {
    return {
      status: "success",
      message: `${full_name} fue agregado y ya puede iniciar sesión con Google.`,
      warning:
        "No se envió el correo porque RESEND_API_KEY no está configurada en Supabase Edge Functions. Cuando esté configurada, usa 'Reenviar correo'.",
    };
  }

  return {
    status: "success",
    message: `${full_name} fue agregado y ya puede iniciar sesión con Google.`,
    warning: `No se pudo entregar el correo de notificación (${emailResult.error ?? "error de envío"}). Puedes reintentar con 'Reenviar correo'.`,
  };
}

/**
 * Resends the onboarding notification email to an existing operator.
 */
export async function resendWelcomeEmailAction(
  userId: string,
): Promise<SimpleActionResult> {
  const session = await requirePermission("users:manage");

  if (!z.guid().safeParse(userId).success) {
    return { ok: false, message: "ID de usuario inválido." };
  }

  if (process.env.LILA_PREVIEW_MODE === "1") {
    return { ok: true, message: "Modo vista previa — reenvío simulado." };
  }

  try {
    const adminDb = createSupabaseServiceClient();
    const { data: userRow } = await adminDb
      .from("user_profiles")
      .select("id, email, first_name, last_name, full_name, status")
      .eq("id", userId)
      .maybeSingle();

    if (!userRow) {
      return { ok: false, message: "Usuario no encontrado." };
    }

    if (userRow.status === "disabled") {
      return {
        ok: false,
        message: "Activa el usuario antes de reenviar la notificación de acceso.",
      };
    }

    const { data: roleJoin } = await adminDb
      .from("user_roles")
      .select("roles(label)")
      .eq("user_id", userId)
      .limit(1);

    const firstRole = (
      roleJoin?.[0] as unknown as { roles?: { label?: string } | null } | undefined
    )?.roles;
    const roleLabel = firstRole?.label ?? "Operador";

    const loginUrl = await resolveLoginUrl();
    const inviterName =
      session.profile.full_name?.trim() || session.email.split("@")[0];

    const emailResult = await sendOperatorWelcomeEmail({
      to: userRow.email,
      firstName:
        userRow.first_name ?? userRow.full_name ?? userRow.email.split("@")[0],
      lastName: userRow.last_name ?? "",
      roleLabel,
      invitedByName: inviterName,
      loginUrl,
    });

    if (!emailResult.delivered) {
      if (emailResult.skippedReason === "missing_api_key") {
        return {
          ok: false,
          message:
            "RESEND_API_KEY no está configurada en Supabase Edge Functions.",
        };
      }
      return {
        ok: false,
        message: `Error al enviar el correo: ${emailResult.error ?? "error desconocido"}`,
      };
    }

    await adminDb
      .from("user_profiles")
      .update({ welcome_email_sent_at: new Date().toISOString() })
      .eq("id", userId);

    revalidatePath("/users");
    return { ok: true, message: `Notificación reenviada a ${userRow.email}.` };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error inesperado";
    console.error("[users] resendWelcomeEmailAction failed:", err);
    return {
      ok: false,
      message: `No se pudo reenviar el correo: ${message}`,
    };
  }
}

/**
 * Updates the assigned PBAC role for an operator.
 */
export async function updateOperatorRoleAction(
  userId: string,
  roleId: string,
): Promise<SimpleActionResult> {
  const session = await requirePermission("users:manage");

  const parsed = UpdateOperatorRoleSchema.safeParse({
    user_id: userId,
    role_id: roleId,
  });

  if (!parsed.success) {
    return { ok: false, message: "Datos inválidos para actualizar el rol." };
  }

  if (process.env.LILA_PREVIEW_MODE === "1") {
    return { ok: true, message: "Modo vista previa — cambio simulado." };
  }

  const adminDb = createSupabaseServiceClient();

  const { data: targetRole } = await adminDb
    .from("roles")
    .select("id, slug, label, role_permissions(permission_key)")
    .eq("id", roleId)
    .maybeSingle();

  if (!targetRole) {
    return { ok: false, message: "El rol seleccionado no existe." };
  }

  const targetPerms = (targetRole.role_permissions ?? []).map(
    (rp: { permission_key: string }) => rp.permission_key,
  );

  // Enforce no-escalation unless caller holds roles:manage
  if (!session.permissions.includes("roles:manage")) {
    if (userId === session.userId) {
      return {
        ok: false,
        message: "No puedes modificar tu propio rol sin permiso de gestión de roles.",
      };
    }
    const hasEscalation = targetPerms.some(
      (perm) => !session.permissions.includes(perm as typeof session.permissions[number]),
    );
    if (hasEscalation) {
      return {
        ok: false,
        message: "No tienes permiso para asignar un rol con más privilegios que los tuyos.",
      };
    }
  }

  // Prevent locking oneself out of user management
  if (userId === session.userId) {
    if (!targetPerms.includes("users:manage")) {
      return {
        ok: false,
        message:
          "No puedes asignarte un rol sin permiso de gestión de usuarios (evita autobloqueo).",
      };
    }
  }

  const { data: userProfile } = await adminDb
    .from("user_profiles")
    .select("id, email")
    .eq("id", userId)
    .maybeSingle();

  if (!userProfile) {
    return { ok: false, message: "Usuario no encontrado." };
  }

  const { data: priorRoles } = await adminDb
    .from("user_roles")
    .select("role_id")
    .eq("user_id", userId);

  await adminDb.from("user_roles").delete().eq("user_id", userId);

  const { error: insertErr } = await adminDb.from("user_roles").insert({
    user_id: userId,
    role_id: targetRole.id,
    assigned_by: session.userId,
  });

  if (insertErr) {
    return {
      ok: false,
      message: `No se pudo asignar el rol: ${insertErr.message}`,
    };
  }

  const legacyRole = toLegacyRoleEnum(targetRole.slug);
  await adminDb
    .from("user_profiles")
    .update({ role: legacyRole })
    .eq("id", userId);

  await adminDb
    .from("operator_allowlist")
    .update({ role_id: targetRole.id, role: legacyRole })
    .eq("email", userProfile.email.trim().toLowerCase());

  await adminDb.from("audit_events").insert({
    actor_id: session.userId,
    table_name: "user_roles",
    record_id: userId,
    action: "operator.role_updated",
    old_data: { role_ids: (priorRoles ?? []).map((r) => r.role_id) },
    new_data: { role_id: targetRole.id, role_label: targetRole.label },
  });

  revalidatePath("/users");
  return { ok: true, message: `Rol actualizado a "${targetRole.label}".` };
}

/**
 * Enables or disables an operator's access to LILA.
 */
export async function toggleOperatorStatusAction(
  userId: string,
  nextStatus: "active" | "disabled",
): Promise<SimpleActionResult> {
  const session = await requirePermission("users:manage");

  const parsed = ToggleStatusSchema.safeParse({
    user_id: userId,
    next_status: nextStatus,
  });

  if (!parsed.success) {
    return { ok: false, message: "Solicitud inválida." };
  }

  if (userId === session.userId && nextStatus === "disabled") {
    return {
      ok: false,
      message: "No puedes desactivar tu propia cuenta.",
    };
  }

  if (process.env.LILA_PREVIEW_MODE === "1") {
    return { ok: true, message: "Modo vista previa — cambio simulado." };
  }

  const adminDb = createSupabaseServiceClient();
  const { data: prior } = await adminDb
    .from("user_profiles")
    .select("status, email")
    .eq("id", userId)
    .maybeSingle();

  if (!prior) {
    return { ok: false, message: "Usuario no encontrado." };
  }

  const { error } = await adminDb
    .from("user_profiles")
    .update({ status: nextStatus })
    .eq("id", userId);

  if (error) {
    return {
      ok: false,
      message: `No se pudo actualizar el estado: ${error.message}`,
    };
  }

  await adminDb.from("audit_events").insert({
    actor_id: session.userId,
    table_name: "user_profiles",
    record_id: userId,
    action: "operator.status_updated",
    old_data: { status: prior.status },
    new_data: { status: nextStatus },
  });

  revalidatePath("/users");
  return {
    ok: true,
    message:
      nextStatus === "active"
        ? `Acceso reactivado para ${prior.email}.`
        : `Acceso desactivado para ${prior.email}.`,
  };
}

/**
 * Creates a new PBAC role (label + permission set) or updates an existing one.
 */
export async function saveRoleAction(
  _prev: RoleActionState,
  formData: FormData,
): Promise<RoleActionState> {
  const session = await requirePermission("roles:manage");

  const rawPerms = formData
    .getAll("permissions")
    .map((v) => String(v))
    .filter((v) => isPermissionKey(v));

  const parsed = SaveRoleSchema.safeParse({
    role_id: String(formData.get("role_id") ?? ""),
    label: String(formData.get("label") ?? ""),
    description: String(formData.get("description") ?? ""),
    permissions: rawPerms,
  });

  if (!parsed.success) {
    const fieldErrors: RoleActionState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof NonNullable<
        RoleActionState["fieldErrors"]
      >;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return {
      status: "error",
      message: "Revisa los campos del rol.",
      fieldErrors,
    };
  }

  if (process.env.LILA_PREVIEW_MODE === "1") {
    return {
      status: "success",
      message: "Modo vista previa — rol simulado.",
    };
  }

  const adminDb = createSupabaseServiceClient();
  const normalizedPermissions: PermissionKey[] = normalizePermissionKeys(
    parsed.data.permissions,
  );

  if (parsed.data.role_id) {
    // Update existing role
    const { data: existingRole } = await adminDb
      .from("roles")
      .select("id, slug, label, description, is_system")
      .eq("id", parsed.data.role_id)
      .maybeSingle();

    if (!existingRole) {
      return { status: "error", message: "El rol que intentas editar no existe." };
    }

    const finalPermissions = existingRole.is_system
      ? normalizePermissionKeys([
          ...normalizedPermissions,
          ...SYSTEM_ADMIN_REQUIRED_PERMISSIONS,
        ])
      : normalizedPermissions;

    const { error: updateErr } = await adminDb
      .from("roles")
      .update({
        label: parsed.data.label,
        description: parsed.data.description,
      })
      .eq("id", existingRole.id);

    if (updateErr) {
      return {
        status: "error",
        message: `No se pudo actualizar el rol: ${updateErr.message}`,
      };
    }

    await adminDb
      .from("role_permissions")
      .delete()
      .eq("role_id", existingRole.id);

    const { error: permErr } = await adminDb.from("role_permissions").insert(
      finalPermissions.map((permission_key) => ({
        role_id: existingRole.id,
        permission_key,
      })),
    );

    if (permErr) {
      return {
        status: "error",
        message: `No se pudieron guardar los permisos del rol: ${permErr.message}`,
      };
    }

    await adminDb.from("audit_events").insert({
      actor_id: session.userId,
      table_name: "roles",
      record_id: existingRole.id,
      action: "role.updated",
      old_data: {
        label: existingRole.label,
        description: existingRole.description,
      },
      new_data: {
        label: parsed.data.label,
        description: parsed.data.description,
        permissions: finalPermissions,
      },
    });

    revalidatePath("/users");
    revalidatePath("/users/roles");
    return {
      status: "success",
      message: `Rol "${parsed.data.label}" actualizado (${finalPermissions.length} permisos).`,
    };
  }

  // Create new custom role
  const baseSlug = slugifyRoleLabel(parsed.data.label);
  const { data: slugCollision } = await adminDb
    .from("roles")
    .select("id")
    .eq("slug", baseSlug)
    .maybeSingle();

  const finalSlug = slugCollision
    ? `${baseSlug}_${Date.now().toString(36).slice(-4)}`
    : baseSlug;

  const { data: createdRole, error: createErr } = await adminDb
    .from("roles")
    .insert({
      slug: finalSlug,
      label: parsed.data.label,
      description: parsed.data.description,
      is_system: false,
    })
    .select("id, label")
    .single();

  if (createErr || !createdRole) {
    return {
      status: "error",
      message: `No se pudo crear el rol: ${createErr?.message ?? "error desconocido"}`,
    };
  }

  const { error: permErr } = await adminDb.from("role_permissions").insert(
    normalizedPermissions.map((permission_key) => ({
      role_id: createdRole.id,
      permission_key,
    })),
  );

  if (permErr) {
    return {
      status: "error",
      message: `El rol se creó pero falló la asignación de permisos: ${permErr.message}`,
    };
  }

  await adminDb.from("audit_events").insert({
    actor_id: session.userId,
    table_name: "roles",
    record_id: createdRole.id,
    action: "role.created",
    new_data: {
      slug: finalSlug,
      label: parsed.data.label,
      description: parsed.data.description,
      permissions: normalizedPermissions,
    },
  });

  revalidatePath("/users");
  revalidatePath("/users/roles");
  return {
    status: "success",
    message: `Rol "${createdRole.label}" creado con ${normalizedPermissions.length} permisos.`,
  };
}

/**
 * Deletes a custom (non-system) role that has no assigned users.
 */
export async function deleteRoleAction(
  roleId: string,
): Promise<SimpleActionResult> {
  const session = await requirePermission("roles:manage");

  if (!z.guid().safeParse(roleId).success) {
    return { ok: false, message: "ID de rol inválido." };
  }

  if (process.env.LILA_PREVIEW_MODE === "1") {
    return { ok: true, message: "Modo vista previa — eliminación simulada." };
  }

  const adminDb = createSupabaseServiceClient();
  const { data: roleRow } = await adminDb
    .from("roles")
    .select("id, label, is_system")
    .eq("id", roleId)
    .maybeSingle();

  if (!roleRow) {
    return { ok: false, message: "El rol no existe." };
  }

  if (roleRow.is_system) {
    return {
      ok: false,
      message: "No se puede eliminar un rol base del sistema.",
    };
  }

  const { count } = await adminDb
    .from("user_roles")
    .select("user_id", { count: "exact", head: true })
    .eq("role_id", roleId);

  if ((count ?? 0) > 0) {
    return {
      ok: false,
      message: `Este rol está asignado a ${count} usuario(s). Reasigna sus roles antes de eliminarlo.`,
    };
  }

  const { error } = await adminDb.from("roles").delete().eq("id", roleId);

  if (error) {
    return {
      ok: false,
      message: `No se pudo eliminar el rol: ${error.message}`,
    };
  }

  await adminDb.from("audit_events").insert({
    actor_id: session.userId,
    table_name: "roles",
    record_id: roleId,
    action: "role.deleted",
    old_data: { label: roleRow.label },
  });

  revalidatePath("/users");
  revalidatePath("/users/roles");
  return { ok: true, message: `Rol "${roleRow.label}" eliminado.` };
}
