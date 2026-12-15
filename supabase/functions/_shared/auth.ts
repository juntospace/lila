import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export interface UserSession {
  userId: string;
  email?: string;
}

export function getAdminClient(): SupabaseClient {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    throw new Error("SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable missing");
  }
  return createClient(supabaseUrl, serviceKey);
}

export class AuthError extends Error {
  readonly status = 401;
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

export class ForbiddenError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export function getCorsHeaders(): Record<string, string> {
  const allowedOrigin = (Deno.env.get("ALLOWED_ORIGIN") ?? "").trim();
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Vary"] = "Origin";
  }
  return headers;
}

export function getAuthErrorStatus(err: unknown): number {
  if (err instanceof AuthError) return 401;
  if (err instanceof ForbiddenError) return 403;
  return 500;
}

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function extractStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) extractStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      extractStrings(v, out);
    }
  }
}

function getAllowedSecretKeys(): string[] {
  const keys: string[] = [];
  const legacyServiceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  if (legacyServiceKey) keys.push(legacyServiceKey);

  const secretKeysEnv = (Deno.env.get("SUPABASE_SECRET_KEYS") ?? "").trim();
  if (secretKeysEnv) {
    if (secretKeysEnv.startsWith("{") || secretKeysEnv.startsWith("[")) {
      try {
        extractStrings(JSON.parse(secretKeysEnv), keys);
      } catch {
        // fall through to comma split
      }
    }
    for (const part of secretKeysEnv.split(",")) {
      const trimmed = part.trim();
      if (trimmed) keys.push(trimmed);
    }
  }
  return keys;
}

async function isVerifiedServiceSecret(token: string, supabaseUrl: string): Promise<boolean> {
  if (!token) return false;

  const allowedKeys = getAllowedSecretKeys();
  for (const key of allowedKeys) {
    if (timingSafeEqual(token, key)) {
      return true;
    }
  }

  // Authoritative fallback: verify any candidate secret (sb_secret_ or legacy
  // service_role JWT that differs from the injected env var) against this
  // project's GoTrue admin endpoint. Only cryptographically valid admin keys
  // for this project receive 200 OK; forged/unsigned tokens and user/anon JWTs
  // are rejected with 401/403.
  if (supabaseUrl) {
    try {
      const res = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/admin/users?per_page=1`, {
        method: "GET",
        headers: {
          apikey: token,
          Authorization: `Bearer ${token}`,
        },
      });
      await res.body?.cancel();
      if (res.ok) return true;
    } catch {
      // Ignore network errors and fall through to rejection
    }
  }

  return false;
}

export async function requireAuth(
  req: Request,
  options?: { requiredPermission?: string },
): Promise<UserSession> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    throw new AuthError("Missing Authorization header");
  }

  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    throw new AuthError("Missing Bearer token");
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
  const supabaseAnonKey = (Deno.env.get("SUPABASE_ANON_KEY") ?? "").trim();

  // Accept service-role callers ONLY after constant-time comparison against
  // configured secret key(s) (or authoritative GoTrue admin verification for sb_secret_).
  // Never trust decoded JWT claims without signature verification.
  if (await isVerifiedServiceSecret(token, supabaseUrl)) {
    const userIdHeader = req.headers.get("x-user-id")?.trim();
    if (userIdHeader) {
      console.info(`[auth] Verified service_role caller acting as x-user-id=${userIdHeader}`);
    }
    return {
      userId: userIdHeader || "system",
      email: "service_role@supabase",
    };
  }

  // Otherwise, verify user session JWT via Supabase Auth (validates signature & expiry)
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new AuthError("Authentication failed: Invalid token");
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token);

  if (error || !user) {
    throw new AuthError(`Authentication failed: ${error?.message || "Invalid token"}`);
  }

  // Verify the authenticated user is an active operator and holds the required permission
  const admin = getAdminClient();
  const { data: profile, error: profileError } = await admin
    .from("user_profiles")
    .select("status")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError || !profile || profile.status !== "active") {
    throw new ForbiddenError("Operator account is inactive or not authorized");
  }

  if (options?.requiredPermission) {
    const { data: roles } = await admin
      .from("user_roles")
      .select("role_id")
      .eq("user_id", user.id);

    const roleIds = (roles ?? []).map((r: { role_id: string }) => r.role_id).filter(Boolean);
    if (roleIds.length === 0) {
      throw new ForbiddenError(`Missing required permission: ${options.requiredPermission}`);
    }

    const { data: permMatch } = await admin
      .from("role_permissions")
      .select("permission_key")
      .in("role_id", roleIds)
      .eq("permission_key", options.requiredPermission)
      .limit(1);

    if (!permMatch || permMatch.length === 0) {
      throw new ForbiddenError(`Missing required permission: ${options.requiredPermission}`);
    }
  }

  return {
    userId: user.id,
    email: user.email,
  };
}

