import "@supabase/functions-js/edge-runtime.d.ts";

import { getAuthErrorStatus, getCorsHeaders, requireAuth, getAdminClient } from "../_shared/auth.ts";
import { recomputeAccount } from "../bac-recon/recompute.ts";

export default {
  fetch: async (req: Request) => {
    const corsHeaders = getCorsHeaders();
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders });
    }

    try {
      // 1. Authenticate Request & Verify recon:write permission
      const session = await requireAuth(req, { requiredPermission: "recon:write" });

      // 2. Parse Body
      const body = await req.json();
      const accountId = body.account_id || body.accountId;

      if (!accountId) {
        return new Response(
          JSON.stringify({ error: "Missing required parameter 'account_id'" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const windowDays = body.window_days ?? body.windowDays;
      const fromDate = body.from_date ?? body.fromDate;
      const fullLifetime = body.full_lifetime ?? body.fullLifetime;

      const options = {
        windowDays: typeof windowDays === "number" ? windowDays : undefined,
        fromDate: typeof fromDate === "string" ? fromDate : undefined,
        fullLifetime: Boolean(fullLifetime),
      };

      // 3. Run Recompute using Admin Supabase Client inside Edge Function
      const adminSupabase = getAdminClient();
      const stats = await recomputeAccount(adminSupabase, accountId, session.userId, options);

      return new Response(
        JSON.stringify({ status: "ok", stats }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err: any) {
      console.error("bac-recon-recompute error:", err);
      const message = err?.message || String(err);
      const status = getAuthErrorStatus(err);
      return new Response(
        JSON.stringify({ error: message }),
        { status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  },
};
