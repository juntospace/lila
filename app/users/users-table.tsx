"use client";

import { useState, useTransition } from "react";
import {
  Check,
  CheckCircle2,
  Clock,
  Mail,
  RefreshCw,
  ShieldOff,
  UserCheck,
  XCircle,
} from "lucide-react";

import {
  resendWelcomeEmailAction,
  toggleOperatorStatusAction,
  updateOperatorRoleAction,
} from "@/app/users/actions";
import type { RoleOption } from "@/app/users/add-user-form";
import { Button } from "@/components/ui/Button";

export type OperatorListItem = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  status: "active" | "disabled";
  role_id: string | null;
  role_label: string;
  first_login_at: string | null;
  welcome_email_sent_at: string | null;
  created_at: string;
};

function formatShortDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("es-PA", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function UsersTable({
  users,
  roles,
  currentUserId,
  canManageUsers,
}: {
  users: OperatorListItem[];
  roles: RoleOption[];
  currentUserId: string;
  canManageUsers: boolean;
}) {
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  return (
    <div className="space-y-3">
      {feedback ? (
        <div
          role="status"
          aria-live="polite"
          className={
            feedback.type === "success"
              ? "flex items-center gap-2 rounded-lg border border-success/30 bg-success-subtle px-4 py-2.5 text-sm text-success"
              : "flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-subtle px-4 py-2.5 text-sm text-danger"
          }
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      ) : null}

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="users-directory-heading"
        className="overflow-x-auto rounded-xl border border-border-subtle bg-bg-surface shadow-e1"
      >
        <table className="w-full border-collapse text-left text-sm">
          <caption id="users-directory-heading" className="sr-only">
            Directorio de usuarios autorizados en LILA
          </caption>
          <thead>
            <tr className="border-b border-border-subtle bg-bg-raised/60 text-xs font-semibold uppercase tracking-wider text-fg-subtle">
              <th scope="col" className="px-4 py-3">
                Usuario
              </th>
              <th scope="col" className="px-4 py-3">
                Rol asignado
              </th>
              <th scope="col" className="px-4 py-3">
                Estado
              </th>
              <th scope="col" className="px-4 py-3">
                Notificación
              </th>
              {canManageUsers ? (
                <th scope="col" className="px-4 py-3 text-right">
                  Acciones
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {users.map((user) => (
              <UserRow
                key={user.id}
                user={user}
                roles={roles}
                isSelf={user.id === currentUserId}
                canManageUsers={canManageUsers}
                onFeedback={setFeedback}
              />
            ))}
          </tbody>
        </table>

        {users.length === 0 ? (
          <div className="p-8 text-center text-sm text-fg-muted">
            No hay usuarios registrados todavía.
          </div>
        ) : null}
      </div>
    </div>
  );
}

function UserRow({
  user,
  roles,
  isSelf,
  canManageUsers,
  onFeedback,
}: {
  user: OperatorListItem;
  roles: RoleOption[];
  isSelf: boolean;
  canManageUsers: boolean;
  onFeedback: (fb: { type: "success" | "error"; text: string }) => void;
}) {
  const [selectedRoleId, setSelectedRoleId] = useState(user.role_id ?? "");
  const [isPending, startTransition] = useTransition();
  const roleDirty = selectedRoleId !== (user.role_id ?? "");

  const displayName =
    [user.first_name, user.last_name].filter(Boolean).join(" ").trim() ||
    user.full_name ||
    user.email.split("@")[0];

  function handleSaveRole() {
    if (!selectedRoleId) return;
    startTransition(async () => {
      const res = await updateOperatorRoleAction(user.id, selectedRoleId);
      onFeedback({
        type: res.ok ? "success" : "error",
        text: res.message,
      });
    });
  }

  function handleResendEmail() {
    startTransition(async () => {
      const res = await resendWelcomeEmailAction(user.id);
      onFeedback({
        type: res.ok ? "success" : "error",
        text: res.message,
      });
    });
  }

  function handleToggleStatus() {
    const nextStatus = user.status === "active" ? "disabled" : "active";
    startTransition(async () => {
      const res = await toggleOperatorStatusAction(user.id, nextStatus);
      onFeedback({
        type: res.ok ? "success" : "error",
        text: res.message,
      });
    });
  }

  return (
    <tr className="hover:bg-bg-raised/40">
      <th scope="row" className="px-4 py-3 font-normal text-fg">
        <div className="font-medium text-fg">
          {displayName}
          {isSelf ? (
            <span className="ml-2 rounded bg-brand-500/15 px-1.5 py-0.5 text-[11px] font-medium text-brand-300">
              Tú
            </span>
          ) : null}
        </div>
        <div className="text-xs text-fg-muted">{user.email}</div>
      </th>

      <td className="px-4 py-3">
        {canManageUsers ? (
          <div className="flex items-center gap-2">
            <label htmlFor={`role-${user.id}`} className="sr-only">
              Rol para {displayName}
            </label>
            <select
              id={`role-${user.id}`}
              value={selectedRoleId}
              onChange={(e) => setSelectedRoleId(e.target.value)}
              disabled={isPending}
              className="h-9 min-w-[180px] rounded border border-border bg-bg-inset px-2.5 text-xs text-fg focus-visible:border-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30 disabled:opacity-50"
            >
              {!user.role_id ? (
                <option value="" disabled>
                  Sin rol asignado
                </option>
              ) : null}
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
            {roleDirty ? (
              <Button
                type="button"
                size="sm"
                onClick={handleSaveRole}
                disabled={isPending}
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Guardar</span>
              </Button>
            ) : null}
          </div>
        ) : (
          <span className="inline-flex items-center rounded bg-bg-raised px-2.5 py-1 text-xs font-medium text-fg">
            {user.role_label}
          </span>
        )}
      </td>

      <td className="px-4 py-3">
        {user.status === "disabled" ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-danger/30 bg-danger-subtle px-2.5 py-0.5 text-xs font-medium text-danger">
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Desactivado
          </span>
        ) : user.first_login_at ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-subtle px-2.5 py-0.5 text-xs font-medium text-success">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Activo
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning-subtle px-2.5 py-0.5 text-xs font-medium text-warning">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            Pendiente de ingreso
          </span>
        )}
      </td>

      <td className="px-4 py-3 text-xs text-fg-muted">
        {user.welcome_email_sent_at ? (
          <div className="flex items-center gap-1.5 text-fg-muted">
            <Mail className="h-3.5 w-3.5 text-success" aria-hidden="true" />
            <span>{formatShortDate(user.welcome_email_sent_at)}</span>
          </div>
        ) : (
          <span className="text-fg-subtle">Sin envío registrado</span>
        )}
      </td>

      {canManageUsers ? (
        <td className="px-4 py-3 text-right">
          <div className="inline-flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleResendEmail}
              disabled={isPending || user.status === "disabled"}
              title="Reenviar correo de notificación de alta"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Reenviar correo</span>
            </Button>

            <Button
              type="button"
              variant={user.status === "active" ? "ghost" : "secondary"}
              size="sm"
              onClick={handleToggleStatus}
              disabled={isPending || isSelf}
              title={
                isSelf
                  ? "No puedes desactivar tu propia cuenta"
                  : user.status === "active"
                    ? "Desactivar acceso del usuario"
                    : "Reactivar acceso del usuario"
              }
            >
              {user.status === "active" ? (
                <>
                  <ShieldOff className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                  <span className="hidden sm:inline text-danger">Desactivar</span>
                </>
              ) : (
                <>
                  <UserCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  <span className="hidden sm:inline text-success">Activar</span>
                </>
              )}
            </Button>
          </div>
        </td>
      ) : null}
    </tr>
  );
}
