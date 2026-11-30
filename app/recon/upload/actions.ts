"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requirePermission } from "@/lib/auth/guard";
import type { IngestResult } from "@/lib/recon/bac";
import type { BgReconciliationSnapshot } from "@/lib/recon/bg";
import {
  createSupabaseServerClient,
  createSupabaseServiceClient,
} from "@/lib/supabase/server";

// =============================================================
// createBankAccount
// =============================================================

const AccountSchema = z.object({
  rail: z.enum(["bac", "bg"]),
  account_number: z
    .string()
    .trim()
    .min(3, "Account number is too short")
    .max(40, "Account number is too long"),
  holder_name: z
    .string()
    .trim()
    .min(2, "Holder name is required")
    .max(160, "Holder name is too long"),
  currency: z.enum(["USD"]),
});

export type AccountActionState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Partial<Record<keyof z.infer<typeof AccountSchema>, string>>;
};

export async function createBankAccount(
  _prev: AccountActionState,
  formData: FormData,
): Promise<AccountActionState> {
  await requirePermission("recon:write");

  const parsed = AccountSchema.safeParse({
    rail: formData.get("rail") ?? "bac",
    account_number: formData.get("account_number"),
    holder_name: formData.get("holder_name"),
    currency: formData.get("currency") ?? "USD",
  });

  if (!parsed.success) {
    const fieldErrors: AccountActionState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof z.infer<typeof AccountSchema>;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { status: "error", message: "Please fix the errors below.", fieldErrors };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("bank_accounts").insert({
    rail: parsed.data.rail,
    account_number: parsed.data.account_number,
    holder_name: parsed.data.holder_name,
    currency: parsed.data.currency,
  });

  if (error) {
    if (error.code === "23505") {
      return {
        status: "error",
        message: "An account with that number already exists on this rail.",
      };
    }
    return { status: "error", message: "Could not create account. Try again." };
  }

  revalidatePath("/recon/upload");
  return { status: "success", message: "Account added." };
}

// =============================================================
// uploadStatement (delegates 100% to Supabase Edge Functions)
// =============================================================

const UploadSchema = z.object({
  account_id: z.string().uuid("Pick an account."),
});

export type BACIngestSurface = IngestResult & {
  rail: "bac";
  accountLabel?: string;
};

export type BGStatementIngestSurface = {
  uploadId: string | null;
  fileWasDuplicate: boolean;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  loanInflowRows: number;
  nonLoanRows: number;
  unknownCodeRows: number;
  warnings: string[];
  rail: "bg";
  fileKind: "statement";
  accountLabel?: string;
};

export type BGAchDetailIngestSurface = {
  uploadId: string | null;
  fileWasDuplicate: boolean;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  approvedRows: number;
  rejectedRows: number;
  warnings: string[];
  rail: "bg";
  fileKind: "ach_detail";
  accountLabel?: string;
};

export type BGYappyIngestSurface = {
  uploadId: string | null;
  fileWasDuplicate: boolean;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  warnings: string[];
  rail: "bg";
  fileKind: "yappy";
  accountLabel?: string;
  settledYappy?: number;
  totalYappy?: number;
};

export type UploadResultSurface =
  | BACIngestSurface
  | BGStatementIngestSurface
  | BGAchDetailIngestSurface
  | BGYappyIngestSurface;

export type UploadActionState = {
  status: "idle" | "success" | "error";
  message?: string;
  result?: UploadResultSurface;
};

const ALLOWED_MIME = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/vnd.ms-excel", // .xls (BAC's default export)
  "application/octet-stream", // some browsers omit MIME
]);

export async function uploadStatement(
  _prev: UploadActionState,
  formData: FormData,
): Promise<UploadActionState> {
  const session = await requirePermission("recon:write");

  const parsed = UploadSchema.safeParse({
    account_id: formData.get("account_id"),
  });
  if (!parsed.success) {
    return { status: "error", message: "Pick an account before uploading." };
  }

  const rawFiles = formData.getAll("file").concat(formData.getAll("files"));
  const files = rawFiles.filter(
    (f): f is File => f instanceof File && f.size > 0,
  );

  if (files.length === 0) {
    return { status: "error", message: "Pick at least one Excel file (.xlsx / .xls) to upload." };
  }

  for (const f of files) {
    if (f.size > 10 * 1024 * 1024) {
      return { status: "error", message: `File "${f.name}" is larger than 10 MB.` };
    }
    if (f.type && !ALLOWED_MIME.has(f.type)) {
      return {
        status: "error",
        message: `Unsupported file type "${f.type}" in "${f.name}". Upload .xlsx exports.`,
      };
    }
  }

  const supabase = await createSupabaseServerClient();

  const { data: account, error: acctErr } = await supabase
    .from("bank_accounts")
    .select("id, account_number, holder_name, rail, currency")
    .eq("id", parsed.data.account_id)
    .single();

  if (acctErr || !account) {
    return { status: "error", message: "Account not found or access denied." };
  }

  const accountLabel = `${account.account_number} · ${account.holder_name}`;
  const { publicEnv, serverEnv } = await import("@/lib/env");
  const serviceKey = serverEnv().SUPABASE_SERVICE_ROLE_KEY;

  // ----- BG rail --------------------------------------------------------
  if (account.rail === "bg") {
    let duplicateFilesCount = 0;
    let newFilesCount = 0;
    let totalNewRows = 0;
    let hasStatement = false;
    let hasAch = false;
    let hasYappy = false;
    const warnings: string[] = [];

    const fnUrl = `${publicEnv.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/bg-recon?format=json&account_id=${account.id}&skip_recompute=true`;

    try {
      for (const f of files) {
        const b = new Uint8Array(await f.arrayBuffer());
        const edgeFormData = new FormData();
        const edgeFile = new File([b], f.name, {
          type: f.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
        edgeFormData.append("file", edgeFile);
        edgeFormData.append("account_id", account.id);
        edgeFormData.append("skip_recompute", "true");

        const response = await fetch(fnUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${serviceKey}`,
            apikey: publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
            "x-user-id": session.userId,
          },
          body: edgeFormData,
        });

        if (!response.ok) {
          const text = await response.text().catch(() => "");
          return {
            status: "error",
            message: `Edge Function bg-recon returned HTTP ${response.status}: ${text}`,
          };
        }

        const edgeData = await response.json();
        if (edgeData && typeof edgeData === "object" && "error" in edgeData && edgeData.error) {
          return {
            status: "error",
            message: `Edge Function bg-recon error: ${edgeData.error}`,
          };
        }

        if (Array.isArray(edgeData?.warnings)) {
          warnings.push(...edgeData.warnings);
        }

        const parsedSummary: Array<{
          filename: string;
          fileType: string;
          rowsCount: number;
          isDuplicate: boolean;
        }> = edgeData?.files_processed || [];

        for (const item of parsedSummary) {
          if (item.isDuplicate) {
            duplicateFilesCount++;
          } else {
            newFilesCount++;
            totalNewRows += item.rowsCount ?? 0;
            if (item.fileType === "statement") hasStatement = true;
            else if (item.fileType === "ach_detail") hasAch = true;
            else if (item.fileType === "yappy") hasYappy = true;
          }
        }
      }
    } catch (edgeErr) {
      return {
        status: "error",
        message: `BG ingest Edge Function failed: ${
          edgeErr instanceof Error ? edgeErr.message : String(edgeErr)
        }`,
      };
    }

    // If ALL files were duplicates, return immediately without corrupting metrics
    if (newFilesCount === 0 && duplicateFilesCount > 0) {
      revalidatePath("/recon/upload");
      revalidatePath(`/recon/accounts/${account.id}`);

      return {
        status: "success",
        message:
          files.length === 1
            ? `File "${files[0].name}" was already uploaded — no new rows.`
            : `All ${files.length} files were already uploaded — no new rows.`,
        result: {
          uploadId: null,
          fileWasDuplicate: true,
          rowsTotal: 0,
          rowsNew: 0,
          rowsDuplicate: duplicateFilesCount,
          loanInflowRows: 0,
          nonLoanRows: 0,
          unknownCodeRows: 0,
          warnings,
          rail: "bg",
          fileKind: "statement",
          accountLabel,
        },
      };
    }

    if (newFilesCount === 0) {
      return {
        status: "error",
        message:
          warnings.length > 0
            ? warnings.join("; ")
            : "Unrecognized BG file(s). Expected Movimientos statements, Detalle ACH files, or Yappy reports.",
      };
    }

    // Execute account-wide recompute across all active files via Edge Function
    let snapshot: BgReconciliationSnapshot | null = null;
    try {
      const { data: edgeRecompute, error: recomputeErr } =
        await supabase.functions.invoke("bg-recon-recompute", {
          body: { account_id: account.id },
        });

      if (recomputeErr || edgeRecompute?.error || !edgeRecompute?.snapshot) {
        return {
          status: "error",
          message: `BG files uploaded, but bg-recon-recompute failed: ${
            edgeRecompute?.error ||
            (recomputeErr instanceof Error ? recomputeErr.message : String(recomputeErr ?? "missing snapshot"))
          }`,
        };
      }
      snapshot = edgeRecompute.snapshot as BgReconciliationSnapshot;
    } catch (recomputeErr) {
      return {
        status: "error",
        message: `BG files uploaded, but bg-recon-recompute failed: ${
          recomputeErr instanceof Error ? recomputeErr.message : String(recomputeErr)
        }`,
      };
    }

    revalidatePath("/recon/upload");
    revalidatePath(`/recon/accounts/${account.id}`);

    const summaryMsg = `Ingested ${newFilesCount} new BG file${newFilesCount === 1 ? "" : "s"}${
      duplicateFilesCount > 0
        ? ` (${duplicateFilesCount} duplicate file${duplicateFilesCount === 1 ? "" : "s"} skipped)`
        : ""
    }: ${snapshot?.controls?.settledBatchesCount ?? 0} of ${
      snapshot?.controls?.totalBatchesCount ?? 0
    } ACH batches settled, ${snapshot?.controls?.settledYappyBatchesCount ?? 0} Yappy deposits reconciled.`;

    if (hasStatement || (!hasAch && !hasYappy)) {
      return {
        status: "success",
        message: summaryMsg,
        result: {
          uploadId: null,
          fileWasDuplicate: false,
          rowsTotal: totalNewRows,
          rowsNew: totalNewRows,
          rowsDuplicate: duplicateFilesCount,
          loanInflowRows: snapshot?.incoming.filter((i) => i.category === "loan").length ?? 0,
          nonLoanRows: snapshot?.incoming.filter((i) => i.category === "non_loan").length ?? 0,
          unknownCodeRows: 0,
          warnings,
          rail: "bg",
          fileKind: "statement",
          accountLabel,
        },
      };
    }

    if (hasAch && !hasYappy) {
      return {
        status: "success",
        message: summaryMsg,
        result: {
          uploadId: null,
          fileWasDuplicate: false,
          rowsTotal: totalNewRows,
          rowsNew: totalNewRows,
          rowsDuplicate: duplicateFilesCount,
          approvedRows: snapshot?.batches.reduce((s, b) => s + (b.succeededTransactions ?? 0), 0) ?? 0,
          rejectedRows: snapshot?.batches.reduce((s, b) => s + (b.declaredRejectedTransactions ?? 0), 0) ?? 0,
          warnings,
          rail: "bg",
          fileKind: "ach_detail",
          accountLabel,
        },
      };
    }

    return {
      status: "success",
      message: summaryMsg,
      result: {
        uploadId: null,
        fileWasDuplicate: false,
        rowsTotal: totalNewRows,
        rowsNew: totalNewRows,
        rowsDuplicate: duplicateFilesCount,
        warnings,
        rail: "bg",
        fileKind: "yappy",
        accountLabel,
        settledYappy: snapshot?.controls?.settledYappyBatchesCount ?? 0,
        totalYappy: snapshot?.controls?.totalYappyBatchesCount ?? 0,
      },
    };
  }

  // ----- BAC rail -------------------------------------------------------
  interface BacEdgeResponse {
    ingestResult?: IngestResult;
    items?: unknown[];
    issues?: string[];
    error?: string;
  }
  let aggregatedResult: IngestResult | null = null;
  let allFilesDuplicate = true;

  try {
    const fnUrl = `${publicEnv.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/bac-recon?format=json&account_id=${account.id}&skip_recompute=true`;

    for (const f of files) {
      const b = new Uint8Array(await f.arrayBuffer());
      const edgeFormData = new FormData();
      const edgeFile = new File([b], f.name, {
        type: f.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      edgeFormData.append("file", edgeFile);
      edgeFormData.append("account_id", account.id);

      const response = await fetch(fnUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceKey}`,
          apikey: publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          "x-user-id": session.userId,
        },
        body: edgeFormData,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        return {
          status: "error",
          message: `Edge Function bac-recon returned HTTP ${response.status}: ${text}`,
        };
      }

      const edgeData = (await response.json()) as BacEdgeResponse;
      if (edgeData && typeof edgeData === "object" && "error" in edgeData && edgeData.error) {
        return {
          status: "error",
          message: `Edge Function bac-recon error: ${edgeData.error}`,
        };
      }

      const res = edgeData?.ingestResult;
      if (res) {
        if (!res.fileWasDuplicate) allFilesDuplicate = false;
        if (!aggregatedResult) {
          aggregatedResult = { ...res };
        } else {
          aggregatedResult.rowsTotal += res.rowsTotal;
          aggregatedResult.rowsNew += res.rowsNew;
          aggregatedResult.rowsDuplicate += res.rowsDuplicate;
          aggregatedResult.fileWasDuplicate = allFilesDuplicate;
          aggregatedResult.warnings.push(...res.warnings);
          aggregatedResult.reversalsPaired += res.reversalsPaired;
          aggregatedResult.reversalsUnpaired = res.reversalsUnpaired;
          aggregatedResult.prBatchesPending = res.prBatchesPending;
        }
      }
    }
  } catch (edgeErr) {
    return {
      status: "error",
      message: `BAC ingest Edge Function failed: ${
        edgeErr instanceof Error ? edgeErr.message : String(edgeErr)
      }`,
    };
  }

  const result: IngestResult = aggregatedResult || {
    uploadId: null,
    fileWasDuplicate: false,
    rowsTotal: 0,
    rowsNew: 0,
    rowsDuplicate: 0,
    dateRangeAdded: null,
    dateRangeOverlap: null,
    prsConfirmedThisRun: 0,
    reversalsPaired: 0,
    reversalsUnpaired: 0,
    prBatchesPending: 0,
    warnings: [],
  };

  if (!result.fileWasDuplicate) {
    try {
      const { data: edgeRecompute, error: recomputeErr } =
        await supabase.functions.invoke("bac-recon-recompute", {
          body: { account_id: account.id },
        });

      const recomputeStats = edgeRecompute?.stats;

      if (recomputeErr || edgeRecompute?.error || !recomputeStats) {
        return {
          status: "error",
          message: `Ingested ${result.rowsNew} rows, but bac-recon-recompute failed: ${
            edgeRecompute?.error ||
            (recomputeErr instanceof Error ? recomputeErr.message : String(recomputeErr ?? "missing stats"))
          }`,
        };
      }

      result.prsConfirmedThisRun = recomputeStats.prsConfirmed;
      result.reversalsPaired = recomputeStats.reversalsPaired;
      result.reversalsUnpaired = recomputeStats.reversalsUnpaired;
      result.prBatchesPending = recomputeStats.prBatchesPending;
    } catch (e) {
      return {
        status: "error",
        message: `Ingested ${result.rowsNew} rows, but bac-recon-recompute failed: ${
          e instanceof Error ? e.message : String(e)
        }`,
      };
    }
  }

  revalidatePath("/recon/upload");
  revalidatePath(`/recon/accounts/${account.id}`);
  return {
    status: "success",
    message: result.fileWasDuplicate
      ? "Same file was already ingested — no new rows."
      : `Ingested ${result.rowsNew} new rows.`,
    result: { ...result, rail: "bac", accountLabel },
  };
}

// =============================================================
// deleteUpload
// =============================================================

export type DeleteUploadResult = {
  status: "ok" | "error";
  message?: string;
  rowsDeleted?: number;
  linksDeleted?: number;
};

/**
 * Wipe an upload's transactions + links, then run an account recompute
 * via Edge Function so any PRs whose linked DA was just deleted settle
 * back to the correct state.
 */
export async function deleteUpload(uploadId: string): Promise<DeleteUploadResult> {
  await requirePermission("recon:write");
  const supabase = await createSupabaseServerClient();

  const { data: upload, error: lookupErr } = await supabase
    .from("recon_uploads")
    .select("id, account_id, original_filename, storage_path")
    .eq("id", uploadId)
    .maybeSingle();
  if (lookupErr) return { status: "error", message: lookupErr.message };
  if (!upload) return { status: "error", message: "Upload not found." };

  const accountId = upload.account_id as string;
  const storagePath = upload.storage_path as string | null;

  const { data: account } = await supabase
    .from("bank_accounts")
    .select("id, rail")
    .eq("id", accountId)
    .single();

  const ID_CHUNK = 200;
  const PAGE = 1000;

  // 1. Collect every transaction id referencing this upload (paginated).
  const txnIds: string[] = [];
  let cursor = 0;
  while (cursor < 200_000) {
    const { data, error } = await supabase
      .from("recon_transactions")
      .select("id")
      .eq("upload_id", uploadId)
      .order("id", { ascending: true })
      .range(cursor, cursor + PAGE - 1);
    if (error) return { status: "error", message: error.message };
    if (!data || data.length === 0) break;
    for (const r of data) txnIds.push(r.id as string);
    if (data.length < PAGE) break;
    cursor += PAGE;
  }

  // 2. Delete recon_links referencing any of these txn ids (chunked, both sides).
  let linksDeleted = 0;
  for (const side of ["pr_txn_id", "da_txn_id"] as const) {
    for (let i = 0; i < txnIds.length; i += ID_CHUNK) {
      const chunk = txnIds.slice(i, i + ID_CHUNK);
      const { data: deleted, error } = await supabase
        .from("recon_links")
        .delete()
        .in(side, chunk)
        .select("pr_txn_id");
      if (error) return { status: "error", message: error.message };
      linksDeleted += deleted?.length ?? 0;
    }
  }

  // 3. Delete the transactions & any legacy ACH batch lines referencing this upload.
  const { error: txnErr } = await supabase
    .from("recon_transactions")
    .delete()
    .eq("upload_id", uploadId);
  if (txnErr) return { status: "error", message: txnErr.message };

  const { error: achLinesErr } = await supabase
    .from("recon_ach_batch_lines")
    .delete()
    .eq("upload_id", uploadId);
  if (achLinesErr) return { status: "error", message: achLinesErr.message };

  // 4. Delete the upload row & storage file.
  const { error: upErr } = await supabase.from("recon_uploads").delete().eq("id", uploadId);
  if (upErr) return { status: "error", message: upErr.message };

  if (storagePath) {
    const adminSupabase = createSupabaseServiceClient();
    const { error: stErr } = await adminSupabase.storage
      .from("recon-statements")
      .remove([storagePath]);
    if (stErr) {
      console.warn(`Failed to remove "${storagePath}" from storage:`, stErr);
    }
  }

  // 5. Recompute the account from remaining uploads via Edge Function.
  const fnName = account?.rail === "bg" ? "bg-recon-recompute" : "bac-recon-recompute";
  try {
    const { data, error } = await supabase.functions.invoke(fnName, {
      body: { account_id: accountId },
    });
    if (error || data?.error) {
      return {
        status: "error",
        message: `Deletion completed but recompute failed: ${
          data?.error || (error instanceof Error ? error.message : String(error))
        }`,
      };
    }
  } catch (err) {
    return {
      status: "error",
      message: `Deletion completed but recompute failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  revalidatePath("/recon/upload");
  revalidatePath(`/recon/accounts/${accountId}`);
  return { status: "ok", rowsDeleted: txnIds.length, linksDeleted };
}
