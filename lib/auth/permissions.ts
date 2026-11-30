/**
 * Canonical atomic permission catalog for LILA.
 *
 * Golden rule (PBAC):
 *   Features, routes, Server Actions, UI controls, and PostgreSQL RLS policies
 *   MUST ALWAYS check atomic permissions — NEVER role names or slugs.
 *   Roles are strictly named groups of permissions with a human-readable label.
 */

export const PERMISSION_KEYS = [
  "portfolio:view",
  "portfolio:export",
  "portfolio:write",
  "portfolio:policy:manage",
  "recon:view",
  "recon:write",
  "recon:export",
  "audit:view",
  "users:view",
  "users:manage",
  "roles:manage",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export type PermissionModule =
  | "Cartera"
  | "Conciliación"
  | "Auditoría"
  | "Usuarios y Accesos";

export type PermissionDefinition = {
  key: PermissionKey;
  module: PermissionModule;
  label: string;
  description: string;
  sortOrder: number;
};

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = [
  {
    key: "portfolio:view",
    module: "Cartera",
    label: "Ver cartera y reportes",
    description:
      "Acceder a instantáneas de cartera, Reporte Junta y Plan de Cobranzas.",
    sortOrder: 10,
  },
  {
    key: "portfolio:export",
    module: "Cartera",
    label: "Exportar cobranzas",
    description: "Descargar reportes de cobranzas en formato Excel (.xlsx).",
    sortOrder: 20,
  },
  {
    key: "portfolio:write",
    module: "Cartera",
    label: "Cargar y eliminar snapshots",
    description:
      "Subir respaldos de LoanDisk y eliminar instantáneas de cartera.",
    sortOrder: 30,
  },
  {
    key: "portfolio:policy:manage",
    module: "Cartera",
    label: "Administrar políticas de riesgo",
    description:
      "Crear y modificar versiones de políticas de provisión y riesgo.",
    sortOrder: 40,
  },
  {
    key: "recon:view",
    module: "Conciliación",
    label: "Ver conciliación bancaria",
    description:
      "Consultar cuentas bancarias, cargas, lotes y transacciones.",
    sortOrder: 50,
  },
  {
    key: "recon:write",
    module: "Conciliación",
    label: "Operar conciliación y cargas",
    description:
      "Crear cuentas, subir extractos, confirmar, rechazar y parear pagos.",
    sortOrder: 60,
  },
  {
    key: "recon:export",
    module: "Conciliación",
    label: "Exportar reportes de conciliación",
    description:
      "Descargar archivos Excel de conciliación BAC, BG y Yappy.",
    sortOrder: 70,
  },
  {
    key: "audit:view",
    module: "Auditoría",
    label: "Ver auditoría de operadores",
    description:
      "Consultar el registro de acciones manuales y eventos de auditoría.",
    sortOrder: 80,
  },
  {
    key: "users:view",
    module: "Usuarios y Accesos",
    label: "Ver directorio de usuarios",
    description:
      "Listar usuarios del sistema, su estado y roles asignados.",
    sortOrder: 90,
  },
  {
    key: "users:manage",
    module: "Usuarios y Accesos",
    label: "Gestionar usuarios e invitaciones",
    description:
      "Agregar usuarios, reenviar correo, cambiar rol y activar/desactivar.",
    sortOrder: 100,
  },
  {
    key: "roles:manage",
    module: "Usuarios y Accesos",
    label: "Gestionar roles y permisos",
    description:
      "Crear, editar y eliminar roles (grupos de permisos con etiqueta).",
    sortOrder: 110,
  },
] as const;

/**
 * Permissions that a system admin role must always retain to prevent
 * accidental administrative lockout.
 */
export const SYSTEM_ADMIN_REQUIRED_PERMISSIONS: readonly PermissionKey[] = [
  "users:view",
  "users:manage",
  "roles:manage",
];

const PERMISSION_SET = new Set<string>(PERMISSION_KEYS);

export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSION_SET.has(value);
}

/**
 * Normalizes and deduplicates raw permission strings from DB rows into
 * strictly typed `PermissionKey[]`.
 */
export function normalizePermissionKeys(
  raw: Iterable<string>,
): PermissionKey[] {
  const seen = new Set<PermissionKey>();
  for (const key of raw) {
    if (isPermissionKey(key)) {
      seen.add(key);
    }
  }
  return Array.from(seen);
}

export function hasPermission(
  granted: readonly PermissionKey[],
  required: PermissionKey,
): boolean {
  return granted.includes(required);
}

export function hasAnyPermission(
  granted: readonly PermissionKey[],
  required: readonly PermissionKey[],
): boolean {
  return required.some((perm) => granted.includes(perm));
}

export function hasAllPermissions(
  granted: readonly PermissionKey[],
  required: readonly PermissionKey[],
): boolean {
  return required.every((perm) => granted.includes(perm));
}

/**
 * Groups permissions by module in canonical display order for the Roles UI.
 */
export function groupPermissionsByModule(
  items: readonly PermissionDefinition[] = PERMISSION_CATALOG,
): Array<{ module: PermissionModule; permissions: PermissionDefinition[] }> {
  const map = new Map<PermissionModule, PermissionDefinition[]>();
  const sorted = [...items].sort((a, b) => a.sortOrder - b.sortOrder);

  for (const item of sorted) {
    const list = map.get(item.module) ?? [];
    list.push(item);
    map.set(item.module, list);
  }

  return Array.from(map.entries()).map(([module, permissions]) => ({
    module,
    permissions,
  }));
}
