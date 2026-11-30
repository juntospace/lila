"use client";

import { useActionState, useEffect, useRef } from "react";
import { AlertTriangle, CheckCircle2, UserPlus } from "lucide-react";

import {
  createOperatorAction,
  type CreateOperatorState,
} from "@/app/users/actions";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Label } from "@/components/ui/Label";

export type RoleOption = {
  id: string;
  label: string;
  description: string;
};

const INITIAL_STATE: CreateOperatorState = { status: "idle" };

export function AddUserForm({
  roles,
  defaultRoleId,
}: {
  roles: RoleOption[];
  defaultRoleId: string;
}) {
  const [state, formAction, isPending] = useActionState(
    createOperatorAction,
    INITIAL_STATE,
  );
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.status === "success") {
      formRef.current?.reset();
    }
  }, [state.status, state.message]);

  return (
    <form
      ref={formRef}
      action={formAction}
      aria-labelledby="add-user-heading"
      className="space-y-5"
    >
      <fieldset disabled={isPending} className="space-y-5">
        <legend className="sr-only">Datos del nuevo usuario</legend>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="first_name">
              Nombre <span aria-hidden="true">*</span>
            </Label>
            <Input
              id="first_name"
              name="first_name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              autoComplete="given-name"
              enterKeyHint="next"
              placeholder="Ej. María"
              aria-invalid={Boolean(state.fieldErrors?.first_name)}
              aria-describedby={
                state.fieldErrors?.first_name ? "first_name-error" : undefined
              }
            />
            {state.fieldErrors?.first_name ? (
              <p id="first_name-error" className="text-xs text-danger">
                {state.fieldErrors.first_name}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="last_name">
              Apellido <span aria-hidden="true">*</span>
            </Label>
            <Input
              id="last_name"
              name="last_name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              autoComplete="family-name"
              enterKeyHint="next"
              placeholder="Ej. Gómez"
              aria-invalid={Boolean(state.fieldErrors?.last_name)}
              aria-describedby={
                state.fieldErrors?.last_name ? "last_name-error" : undefined
              }
            />
            {state.fieldErrors?.last_name ? (
              <p id="last_name-error" className="text-xs text-danger">
                {state.fieldErrors.last_name}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="email">
              Correo electrónico <span aria-hidden="true">*</span>
            </Label>
            <Input
              id="email"
              name="email"
              type="email"
              required
              maxLength={160}
              autoComplete="email"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="nombre@somosjunto.com"
              aria-invalid={Boolean(state.fieldErrors?.email)}
              aria-describedby={
                state.fieldErrors?.email ? "email-error" : "email-hint"
              }
            />
            {state.fieldErrors?.email ? (
              <p id="email-error" className="text-xs text-danger">
                {state.fieldErrors.email}
              </p>
            ) : (
              <p id="email-hint" className="text-xs text-fg-subtle">
                Debe coincidir con su cuenta de Google.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="role_id">
              Rol <span aria-hidden="true">*</span>
            </Label>
            <select
              id="role_id"
              name="role_id"
              defaultValue={defaultRoleId}
              required
              aria-invalid={Boolean(state.fieldErrors?.role_id)}
              aria-describedby={
                state.fieldErrors?.role_id ? "role_id-error" : undefined
              }
              className="h-11 w-full rounded border border-border bg-bg-inset px-3 text-sm text-fg transition-colors focus-visible:border-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
            {state.fieldErrors?.role_id ? (
              <p id="role_id-error" className="text-xs text-danger">
                {state.fieldErrors.role_id}
              </p>
            ) : null}
          </div>
        </div>
      </fieldset>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="status" aria-live="polite" className="min-w-0 flex-1 space-y-1">
          {state.status === "success" && state.message ? (
            <p className="flex items-start gap-2 text-sm text-success">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{state.message}</span>
            </p>
          ) : null}
          {state.warning ? (
            <p className="flex items-start gap-2 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{state.warning}</span>
            </p>
          ) : null}
          {state.status === "error" && state.message ? (
            <p className="text-sm text-danger">{state.message}</p>
          ) : null}
          {state.status === "idle" ? (
            <p className="text-xs text-fg-subtle">
              Al agregar el usuario, podrá ingresar de inmediato con Google y recibirá una notificación por correo.
            </p>
          ) : null}
        </div>

        <Button type="submit" disabled={isPending} className="shrink-0">
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          <span>{isPending ? "Agregando…" : "Agregar usuario"}</span>
        </Button>
      </div>
    </form>
  );
}
