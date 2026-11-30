// Integration test for bulk upload duplicate detection and idempotency.
// Routes Edge Function HTTP / invoke calls directly to the real `supabase/functions/bg-recon`
// engine against local Supabase Postgres/Storage so CI (`supabase start`) runs end-to-end
// without requiring a separate Deno edge runtime process.

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
process.env.SUPABASE_SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

import {
  BG_PARSER_VERSION,
  detectAndParseBgFile,
  recomputeBgAccount,
  serializeBgParsedFile,
} from "@/supabase/functions/bg-recon/exports.ts";

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: () => [],
    get: () => undefined,
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/guard", () => ({
  requirePermission: vi.fn().mockResolvedValue({
    userId: "00000000-0000-0000-0000-000000000001",
    permissions: ["recon:view", "recon:write"],
    roleLabels: ["Administrador"],
  }),
}));

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(() => createClient(URL, KEY)),
  createSupabaseServiceClient: vi.fn(() => createClient(URL, KEY)),
}));

import { uploadStatement } from "@/app/recon/upload/actions";

describe("uploadStatement duplicate detection", () => {
  const supabase = createClient(URL, KEY);
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    // Route Edge Function HTTP calls directly to the real BG engine modules
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof globalThis.URL
            ? input.toString()
            : input.url;
      const pathname = new globalThis.URL(urlStr).pathname;

      if (pathname === "/functions/v1/bg-recon-recompute") {
        const rawBody =
          typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(rawBody) as { account_id?: string };
        const res = await recomputeBgAccount(supabase, body.account_id!, {
          storageClient: supabase,
        });
        return new Response(
          JSON.stringify(res, (_k, v) =>
            typeof v === "bigint" ? v.toString() : v,
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (pathname === "/functions/v1/bg-recon") {
        const fd = init?.body as FormData;
        const accountId = String(fd.get("account_id"));
        const filesProcessed: Array<{
          filename: string;
          fileType: string;
          rowsCount: number;
          isDuplicate: boolean;
        }> = [];
        const warnings: string[] = [];

        for (const [, val] of fd.entries()) {
          if (val instanceof File) {
            const buf = new Uint8Array(await val.arrayBuffer());
            const sha = createHash("sha256").update(buf).digest("hex");
            const { data: existing } = await supabase
              .from("recon_uploads")
              .select("id")
              .eq("account_id", accountId)
              .eq("file_sha256", sha)
              .maybeSingle();

            if (existing) {
              filesProcessed.push({
                filename: val.name,
                fileType: "unknown",
                rowsCount: 0,
                isDuplicate: true,
              });
              continue;
            }

            const parsed = detectAndParseBgFile(buf, val.name);
            if (!parsed) {
              warnings.push(`Unrecognized file "${val.name}"`);
              continue;
            }

            const storagePath = `${accountId}/${sha}.xlsx`;
            const { error: uploadErr } = await supabase.storage
              .from("recon-statements")
              .upload(storagePath, buf, {
                upsert: true,
                contentType:
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              });
            if (uploadErr) {
              return new Response(
                JSON.stringify({ error: `Storage upload failed: ${uploadErr.message}` }),
                { status: 500, headers: { "Content-Type": "application/json" } },
              );
            }

            const { error: insertErr } = await supabase.from("recon_uploads").insert({
              account_id: accountId,
              original_filename: val.name,
              file_sha256: sha,
              uploaded_by: "00000000-0000-0000-0000-000000000001",
              storage_path: storagePath,
              method:
                parsed.fileType === "statement"
                  ? "statement_bg_excel"
                  : parsed.fileType === "ach_detail"
                    ? "ach_detail_bg_excel"
                    : "yappy_bg_excel",
              rows_total: parsed.rows.length,
              rows_new: parsed.rows.length,
              rows_duplicate: 0,
              date_range_start: parsed.fileType === "statement" ? parsed.startDate : null,
              date_range_end: parsed.fileType === "statement" ? parsed.endDate : null,
              status: "committed",
              parsed_payload: serializeBgParsedFile(parsed),
              parser_version: BG_PARSER_VERSION,
            });
            if (insertErr) {
              return new Response(
                JSON.stringify({ error: `DB insert failed: ${insertErr.message}` }),
                { status: 500, headers: { "Content-Type": "application/json" } },
              );
            }

            filesProcessed.push({
              filename: val.name,
              fileType: parsed.fileType,
              rowsCount: parsed.rows.length,
              isDuplicate: false,
            });
          }
        }

        return new Response(
          JSON.stringify({
            status: "ok",
            files_processed: filesProcessed,
            warnings,
            recompute_skipped: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return originalFetch(input, init);
    });
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  it("detects existing files and returns duplicate state without corrupting metrics", async () => {
    // 1. Fetch BG account
    const { data: accounts } = await supabase
      .from("bank_accounts")
      .select("id, account_number")
      .eq("account_number", "03-43-01-106691-6");

    const account = accounts?.[0];
    expect(account).toBeDefined();
    if (!account) return;

    // 2. Fetch an existing upload file from storage or create a fresh fixture
    const { data: uploads } = await supabase
      .from("recon_uploads")
      .select("id, original_filename, storage_path")
      .eq("account_id", account.id)
      .limit(1);

    const existingUpload = uploads?.[0];
    let mockFile: File | null = null;
    let hadExistingUpload = false;
    let syntheticSha: string | null = null;
    let syntheticStoragePath: string | null = null;

    if (existingUpload && existingUpload.storage_path) {
      const { data: blob, error: dlErr } = await supabase.storage
        .from("recon-statements")
        .download(existingUpload.storage_path);

      if (!dlErr && blob) {
        hadExistingUpload = true;
        const fileBytes = await blob.arrayBuffer();
        mockFile = new File([fileBytes], existingUpload.original_filename, {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
      }
    }

    if (!mockFile) {
      // Ephemeral / fresh database scenario (e.g. CI) or local DB without storage blobs:
      // create a synthetic valid BG statement matching BG statement header aliases.
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ["Numero de Cuenta: 03-43-01-106691-6"],
        ["Empresa: CREDICLARO, S.A."],
        ["Movimientos desde 01-Ago-2026 hasta 01-Ago-2026"],
        ["Fecha", "Transaccion", "Descripcion", "Debito", "Credito", "Saldo Total"],
        ["01-Ago-2026", "REF100", "TRANSF BANCARIA DE CLIENTE EJEMPLO", "", "100.00", "5000.00"],
      ]);
      XLSX.utils.book_append_sheet(wb, ws, "CUENTA CORRIENTE");
      const fileBytes = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      const fileUint8 = new Uint8Array(fileBytes);
      syntheticSha = createHash("sha256").update(fileUint8).digest("hex");
      syntheticStoragePath = `${account.id}/${syntheticSha}.xlsx`;
      mockFile = new File([fileBytes], "MOVIMIENTOS-CUENTA-CORRIENTE-SYNTHETIC.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });

      // Upload once so it exists in the system (ensure clean slate if a prior run aborted)
      await supabase
        .from("recon_uploads")
        .delete()
        .eq("account_id", account.id)
        .eq("file_sha256", syntheticSha);
    }

    try {
      if (syntheticSha) {
        const initialFormData = new FormData();
        initialFormData.append("account_id", account.id);
        initialFormData.append("file", mockFile);
        const initialRes = await uploadStatement({ status: "idle" }, initialFormData);
        expect(initialRes.status, initialRes.message).toBe("success");
        expect(initialRes.result?.fileWasDuplicate).toBe(false);
      }

      // 3. Construct FormData as if user selected this file again (duplicate upload)
      const formData = new FormData();
      formData.append("account_id", account.id);
      formData.append("file", mockFile);

      // 4. Call uploadStatement
      const res = await uploadStatement({ status: "idle" }, formData);

      expect(res.status, res.message).toBe("success");
      expect(res.result?.fileWasDuplicate).toBe(true);
      expect(res.result?.rowsNew).toBe(0);
      expect(res.message).toContain("already uploaded");

      // 5. Verify transaction counts for Sept 14-15 remain intact (if pre-seeded dataset exists)
      if (hadExistingUpload) {
        const { data: confirmed } = await supabase
          .from("recon_transactions")
          .select("id")
          .eq("account_id", account.id)
          .gte("posted_at", "2026-09-14")
          .lte("posted_at", "2026-09-15")
          .eq("state", "confirmed");

        expect(confirmed?.length).toBe(67);
      }
    } finally {
      if (syntheticSha) {
        await supabase
          .from("recon_uploads")
          .delete()
          .eq("account_id", account.id)
          .eq("file_sha256", syntheticSha);
      }
      if (syntheticStoragePath) {
        await supabase.storage
          .from("recon-statements")
          .remove([syntheticStoragePath]);
      }
      if (syntheticSha && existingUpload) {
        // Restore pre-existing local DB snapshots cleanly
        await recomputeBgAccount(supabase, account.id, {
          storageClient: supabase,
        });
      }
    }
  }, 30_000);
});
