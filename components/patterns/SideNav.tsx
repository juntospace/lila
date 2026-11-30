"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  ClipboardList,
  FileSpreadsheet,
  Layers,
  LayoutDashboard,
  Sparkles,
  UserCircle2,
  Users,
  type LucideIcon,
} from "lucide-react";

import { hasAnyPermission, type PermissionKey } from "@/lib/auth/permissions";
import { cn } from "@/lib/utils/cn";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** If set, user must have at least one of these atomic permissions to view the link. */
  anyPermission?: readonly PermissionKey[];
};

const NAV: readonly NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  {
    href: "/portfolio",
    label: "Cartera",
    icon: Layers,
    anyPermission: ["portfolio:view"],
  },
  {
    href: "/portfolio/board",
    label: "Reporte Junta",
    icon: BarChart3,
    anyPermission: ["portfolio:view"],
  },
  {
    href: "/portfolio/collections",
    label: "Plan Cobranzas",
    icon: Sparkles,
    anyPermission: ["portfolio:view"],
  },
  {
    href: "/recon/upload",
    label: "Reconciliation",
    icon: FileSpreadsheet,
    anyPermission: ["recon:view"],
  },
  {
    href: "/recon/audit",
    label: "Operator audit",
    icon: ClipboardList,
    anyPermission: ["audit:view"],
  },
  {
    href: "/users",
    label: "Usuarios y Accesos",
    icon: Users,
    anyPermission: ["users:view", "users:manage", "roles:manage"],
  },
  { href: "/profile", label: "Profile", icon: UserCircle2 },
];

export function SideNav({
  permissions,
}: {
  permissions: readonly PermissionKey[];
}) {
  const pathname = usePathname();

  const visibleItems = NAV.filter((item) =>
    item.anyPermission ? hasAnyPermission(permissions, item.anyPermission) : true,
  );

  return (
    <nav className="flex flex-1 flex-col gap-1 px-3 py-4">
      {visibleItems.map(({ href, label, icon: Icon }) => {
        const active =
          href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded px-3 py-2 text-sm",
              active
                ? "bg-bg-raised text-fg"
                : "text-fg-muted hover:bg-bg-raised hover:text-fg",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
