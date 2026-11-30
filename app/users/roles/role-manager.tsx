"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import {
  CheckCircle2,
  Lock,
  Plus,
  Shield,
  Trash2,
  XCircle,
} from "lucide-react";

import {
  deleteRoleAction,
  saveRoleAction,
  type RoleActionState,
} from "@/app/users/actions";
import { Button } from "@/components/ui/Button";
import {
  Card,
  CardBody,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Label } from "@/components/ui/Label";
import {
  groupPermissionsByModule,
  SYSTEM_ADMIN_REQUIRED_PERMISSIONS,
  type PermissionKey,
} from "@/lib/auth/permissions";

export type RoleWithPermissions = {
  id: string;
  slug: string;
  label: string;
  description: string;
  is_system: boolean;
  permissions: PermissionKey[];
  user_count: number;
};

const INITIAL_ROLE_STATE: RoleActionState = { status: "idle" };

export function RoleManager({ roles }: { roles: RoleWithPermissions[] }) {
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(
    roles[0]?.id ?? null,
  );
  const [isCreating, setIsCreating] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [isDeleting, startDeleteTransition] = useTransition();

  const activeRole = isCreating
    ? null
    : roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null;

  function handleStartCreate() {
    setDeleteFeedback(null);
    setIsCreating(true);
  }

  function handleSelectRole(id: string) {
    setDeleteFeedback(null);
    setIsCreating(false);
    setSelectedRoleId(id);
  }

  function handleDeleteRole(role: RoleWithPermissions) {
    setDeleteFeedback(null);
    startDeleteTransition(async () => {
      const res = await deleteRoleAction(role.id);
      setDeleteFeedback({
        type: res.ok ? "success" : "error",
        text: res.message,
      });
      if (res.ok && selectedRoleId === role.id) {
        const next = roles.find((r) => r.id !== role.id);
        setSelectedRoleId(next?.id ?? null);
      }
    });
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_1fr]">
      {/* Role selector sidebar */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg">
            Roles ({roles.length})
          </h2>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={handleStartCreate}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Nuevo rol</span>
          </Button>
        </div>

        {deleteFeedback ? (
          <div
            role="status"
            aria-live="polite"
            className={
              deleteFeedback.type === "success"
                ? "flex items-center gap-2 rounded-lg border border-success/30 bg-success-subtle px-3 py-2 text-xs text-success"
                : "flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-subtle px-3 py-2 text-xs text-danger"
            }
          >
            {deleteFeedback.type === "success" ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{deleteFeedback.text}</span>
          </div>
        ) : null}

        <ul className="space-y-2" aria-label="Lista de roles">
          {roles.map((role) => {
            const selected = !isCreating && activeRole?.id === role.id;
            return (
              <li key={role.id}>
                <button
                  type="button"
                  onClick={() => handleSelectRole(role.id)}
                  className={
                    selected
                      ? "w-full rounded-lg border border-brand-500/50 bg-brand-500/10 p-3.5 text-left transition-colors"
                      : "w-full rounded-lg border border-border-subtle bg-bg-surface p-3.5 text-left transition-colors hover:bg-bg-raised"
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-fg">
                      <Shield className="h-3.5 w-3.5 text-brand-400" aria-hidden="true" />
                      {role.label}
                    </span>
                    {role.is_system ? (
                      <span className="inline-flex items-center gap-1 rounded bg-bg-raised px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
                        <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                        Base
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1.5 flex items-center gap-3 text-xs text-fg-muted">
                    <span>{role.permissions.length} permisos</span>
                    <span>·</span>
                    <span>
                      {role.user_count}{" "}
                      {role.user_count === 1 ? "usuario" : "usuarios"}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Role editor card */}
      <RoleEditorCard
        key={isCreating ? "new-role" : (activeRole?.id ?? "empty")}
        role={activeRole}
        isCreating={isCreating}
        isDeleting={isDeleting}
        onCreated={() => setIsCreating(false)}
        onDelete={handleDeleteRole}
      />
    </div>
  );
}

function RoleEditorCard({
  role,
  isCreating,
  isDeleting,
  onCreated,
  onDelete,
}: {
  role: RoleWithPermissions | null;
  isCreating: boolean;
  isDeleting: boolean;
  onCreated: () => void;
  onDelete: (role: RoleWithPermissions) => void;
}) {
  const [state, formAction, isPending] = useActionState(
    saveRoleAction,
    INITIAL_ROLE_STATE,
  );
  const [checkedPerms, setCheckedPerms] = useState<Set<PermissionKey>>(
    () => new Set(role?.permissions ?? []),
  );

  useEffect(() => {
    if (isCreating && state.status === "success") {
      onCreated();
    }
  }, [isCreating, state.status, onCreated]);

  const moduleGroups = groupPermissionsByModule();

  function togglePerm(key: PermissionKey) {
    if (
      role?.is_system &&
      SYSTEM_ADMIN_REQUIRED_PERMISSIONS.includes(key)
    ) {
      return;
    }
    setCheckedPerms((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle id="role-editor-heading">
            {isCreating ? "Crear nuevo rol" : `Editar rol: ${role?.label ?? ""}`}
          </CardTitle>
          <CardDescription>
            Un rol es únicamente una etiqueta que agrupa permisos atómicos. Cada módulo del sistema evalúa exclusivamente los permisos marcados aquí.
          </CardDescription>
        </div>

        {!isCreating && role && !role.is_system ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onDelete(role)}
            disabled={isDeleting || isPending || role.user_count > 0}
            title={
              role.user_count > 0
                ? "Reasigna los usuarios de este rol antes de eliminarlo"
                : "Eliminar rol personalizado"
            }
          >
            <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
            <span className="text-danger">Eliminar</span>
          </Button>
        ) : null}
      </CardHeader>

      <CardBody>
        <form
          action={formAction}
          aria-labelledby="role-editor-heading"
          className="space-y-6"
        >
          {role && !isCreating ? (
            <input type="hidden" name="role_id" value={role.id} />
          ) : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="role_label">
                Etiqueta del rol <span aria-hidden="true">*</span>
              </Label>
              <Input
                id="role_label"
                name="label"
                type="text"
                required
                minLength={2}
                maxLength={60}
                defaultValue={isCreating ? "" : (role?.label ?? "")}
                placeholder="Ej. Auditor de Cartera"
                aria-invalid={Boolean(state.fieldErrors?.label)}
                aria-describedby={
                  state.fieldErrors?.label ? "role_label-error" : undefined
                }
              />
              {state.fieldErrors?.label ? (
                <p id="role_label-error" className="text-xs text-danger">
                  {state.fieldErrors.label}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="role_description">Descripción</Label>
              <Input
                id="role_description"
                name="description"
                type="text"
                maxLength={240}
                defaultValue={isCreating ? "" : (role?.description ?? "")}
                placeholder="Resumen breve de responsabilidades"
              />
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
                Permisos incluidos ({checkedPerms.size})
              </h3>
              {role?.is_system ? (
                <span className="text-xs text-fg-subtle">
                  Los permisos administrativos del rol base están protegidos.
                </span>
              ) : null}
            </div>

            {state.fieldErrors?.permissions ? (
              <p className="text-xs text-danger">
                {state.fieldErrors.permissions}
              </p>
            ) : null}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {moduleGroups.map((group) => (
                <fieldset
                  key={group.module}
                  disabled={isPending}
                  className="rounded-lg border border-border-subtle bg-bg-inset/50 p-4"
                >
                  <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-brand-300">
                    {group.module}
                  </legend>
                  <div className="mt-2 space-y-3">
                    {group.permissions.map((perm) => {
                      const locked =
                        Boolean(role?.is_system) &&
                        SYSTEM_ADMIN_REQUIRED_PERMISSIONS.includes(perm.key);
                      const checked = locked || checkedPerms.has(perm.key);
                      const inputId = `perm-${role?.id ?? "new"}-${perm.key}`;

                      return (
                        <div key={perm.key} className="flex items-start gap-3">
                          <input
                            id={inputId}
                            type="checkbox"
                            name="permissions"
                            value={perm.key}
                            checked={checked}
                            onChange={() => togglePerm(perm.key)}
                            readOnly={locked}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-border bg-bg-inset accent-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                          />
                          <label
                            htmlFor={inputId}
                            className="min-w-0 flex-1 cursor-pointer select-none"
                          >
                            <span className="flex items-center gap-1.5 text-sm font-medium text-fg">
                              {perm.label}
                              {locked ? (
                                <Lock
                                  className="h-3 w-3 text-fg-subtle"
                                  aria-label="Permiso obligatorio"
                                />
                              ) : null}
                            </span>
                            <span className="mt-0.5 block text-xs text-fg-muted">
                              {perm.description}
                            </span>
                            <span className="mt-0.5 block font-mono text-[11px] text-fg-subtle">
                              {perm.key}
                            </span>
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t border-border-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div role="status" aria-live="polite" className="min-w-0 flex-1">
              {state.status === "success" && state.message ? (
                <p className="flex items-center gap-2 text-sm text-success">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{state.message}</span>
                </p>
              ) : state.status === "error" && state.message ? (
                <p className="text-sm text-danger">{state.message}</p>
              ) : (
                <p className="text-xs text-fg-subtle">
                  Los permisos actualizados aplican de inmediato a todos los usuarios con este rol.
                </p>
              )}
            </div>

            <Button type="submit" disabled={isPending} className="shrink-0">
              {isPending
                ? "Guardando…"
                : isCreating
                  ? "Crear rol"
                  : "Guardar cambios"}
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
