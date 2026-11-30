import { describe, expect, it } from "vitest";

import {
  groupPermissionsByModule,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  isPermissionKey,
  normalizePermissionKeys,
  PERMISSION_CATALOG,
  PERMISSION_KEYS,
  SYSTEM_ADMIN_REQUIRED_PERMISSIONS,
} from "@/lib/auth/permissions";

describe("PBAC permissions helpers", () => {
  it("catalog matches PERMISSION_KEYS 1:1 with no duplicates", () => {
    const catalogKeys = PERMISSION_CATALOG.map((p) => p.key);
    expect(new Set(catalogKeys).size).toBe(PERMISSION_KEYS.length);
    for (const key of PERMISSION_KEYS) {
      expect(catalogKeys).toContain(key);
      expect(isPermissionKey(key)).toBe(true);
    }
    expect(isPermissionKey("nonexistent:perm")).toBe(false);
  });

  it("normalizes and deduplicates raw permission keys while dropping unknown keys", () => {
    const normalized = normalizePermissionKeys([
      "portfolio:view",
      "recon:write",
      "portfolio:view",
      "invalid:key",
      "admin",
    ]);
    expect(normalized).toEqual(["portfolio:view", "recon:write"]);
  });

  it("evaluates single, any, and all permission checks accurately", () => {
    const granted = ["portfolio:view", "recon:view", "audit:view"] as const;

    expect(hasPermission(granted, "portfolio:view")).toBe(true);
    expect(hasPermission(granted, "portfolio:write")).toBe(false);

    expect(hasAnyPermission(granted, ["users:manage", "audit:view"])).toBe(true);
    expect(hasAnyPermission(granted, ["users:manage", "roles:manage"])).toBe(false);

    expect(hasAllPermissions(granted, ["portfolio:view", "recon:view"])).toBe(true);
    expect(hasAllPermissions(granted, ["portfolio:view", "recon:write"])).toBe(false);
  });

  it("groups permissions by module in canonical order", () => {
    const grouped = groupPermissionsByModule();
    expect(grouped.map((g) => g.module)).toEqual([
      "Cartera",
      "Conciliación",
      "Auditoría",
      "Usuarios y Accesos",
    ]);
    const total = grouped.reduce((acc, g) => acc + g.permissions.length, 0);
    expect(total).toBe(PERMISSION_KEYS.length);
  });

  it("keeps required system admin permissions inside PERMISSION_KEYS", () => {
    for (const key of SYSTEM_ADMIN_REQUIRED_PERMISSIONS) {
      expect(isPermissionKey(key)).toBe(true);
    }
  });
});
