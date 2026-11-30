"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShieldCheck, Users } from "lucide-react";

import { cn } from "@/lib/utils/cn";

export function UsersNavTabs({
  canViewUsers,
  canManageRoles,
}: {
  canViewUsers: boolean;
  canManageRoles: boolean;
}) {
  const pathname = usePathname();

  const tabs = [
    ...(canViewUsers
      ? [
          {
            href: "/users",
            label: "Usuarios",
            icon: Users,
            active: pathname === "/users",
          },
        ]
      : []),
    ...(canManageRoles
      ? [
          {
            href: "/users/roles",
            label: "Roles y Permisos",
            icon: ShieldCheck,
            active: pathname.startsWith("/users/roles"),
          },
        ]
      : []),
  ];

  if (tabs.length <= 1) return null;

  return (
    <nav
      aria-label="Secciones de usuarios y accesos"
      className="mb-6 flex flex-wrap gap-2 border-b border-border-subtle pb-3"
    >
      {tabs.map(({ href, label, icon: Icon, active }) => (
        <Link
          key={href}
          href={href}
          aria-current={active ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center gap-2 rounded px-4 py-2 text-sm font-medium transition-colors",
            active
              ? "bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30"
              : "text-fg-muted hover:bg-bg-raised hover:text-fg",
          )}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}
