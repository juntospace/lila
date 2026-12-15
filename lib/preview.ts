import { PERMISSION_KEYS } from "@/lib/auth/permissions";
import type { OperatorSession } from "@/lib/auth/guard";
import {
  DEFAULT_NOTIFICATION_PREFS,
  type UserProfileRow,
} from "@/lib/supabase/types";

/**
 * Preview mode bypasses Supabase Auth so the UI can be browsed without
 * a real Supabase project. Enabled via LILA_PREVIEW_MODE=1. Never enable
 * this in any deployed environment.
 */
export function isPreviewMode(): boolean {
  if (process.env.LILA_PREVIEW_MODE !== "1") {
    return false;
  }
  if (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production"
  ) {
    throw new Error(
      "Security violation: LILA_PREVIEW_MODE cannot be enabled in production.",
    );
  }
  return true;
}

export const PREVIEW_PROFILE: UserProfileRow = {
  id: "00000000-0000-0000-0000-000000000000",
  email: "preview@junto.app",
  first_name: "Vero",
  last_name: "Preview",
  full_name: "Vero Preview",
  phone: "+507 6000 0000",
  role: "admin",
  language: "es",
  notification_prefs: DEFAULT_NOTIFICATION_PREFS,
  status: "active",
  invited_by: null,
  invited_at: null,
  welcome_email_sent_at: null,
  first_login_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

export const PREVIEW_SESSION: OperatorSession = {
  userId: PREVIEW_PROFILE.id,
  email: PREVIEW_PROFILE.email,
  profile: PREVIEW_PROFILE,
  permissions: [...PERMISSION_KEYS],
  roleLabels: ["Administrador"],
};
