// Snapshot synchronization into Supabase tables for Banco General (CCBG v2) in Edge Function.

import type { SupabaseClient } from "@supabase/supabase-js";

import type { BgAssignmentCategory, BgManualAssignment, BgReconciliationSnapshot } from "./types.ts";

export interface SyncSnapshotResult {
  batchesUpserted: number;
  yappyBatchesUpserted: number;
  yappyLinesUpserted: number;
  coverageDaysUpserted: number;
  pendingTasksUpserted: number;
  alertsUpserted: number;
  incomingUpserted: number;
  yappyDepositsUpserted: number;
  achBatchesUpserted: number;
}

export async function syncSnapshotToDatabase(
  supabase: SupabaseClient,
  accountId: string,
  snapshot: BgReconciliationSnapshot,
): Promise<SyncSnapshotResult> {
  const CHUNK_SIZE = 500;

  // 1. Sync Coverage (replace stale dates cleanly)
  const { error: delCovErr } = await supabase
    .from("recon_bg_coverage")
    .delete()
    .eq("account_id", accountId);
  if (delCovErr) {
    console.error("Error clearing recon_bg_coverage:", delCovErr);
    throw delCovErr;
  }

  const allCoverageDates = Array.from(
    new Set([
      ...snapshot.coverageDays,
      ...snapshot.controls.quarantinedDays,
      ...snapshot.controls.provisionalCoverageDays,
    ]),
  );

  const coverageInserts = allCoverageDates.map((dateStr) => ({
    account_id: accountId,
    coverage_date: dateStr,
    is_provisional: snapshot.controls.provisionalCoverageDays.includes(dateStr),
    is_quarantined: snapshot.controls.quarantinedDays.includes(dateStr),
    source_filenames: snapshot.generatedFrom,
  }));

  for (let i = 0; i < coverageInserts.length; i += CHUNK_SIZE) {
    const chunk = coverageInserts.slice(i, i + CHUNK_SIZE);
    const { error: covErr } = await supabase
      .from("recon_bg_coverage")
      .upsert(chunk, { onConflict: "account_id,coverage_date" });
    if (covErr) {
      console.error("Error upserting recon_bg_coverage:", covErr);
      throw covErr;
    }
  }

  // 2. Sync ACH Batches (soft-delete obsolete snapshot rows before reactivating current ones)
  const { error: deactBatchErr } = await supabase
    .from("recon_bg_batches")
    .update({ is_active: false })
    .eq("account_id", accountId);
  if (deactBatchErr) {
    console.error("Error deactivating stale recon_bg_batches:", deactBatchErr);
    throw deactBatchErr;
  }

  const batchInserts = snapshot.batches.map((b) => ({
    account_id: accountId,
    batch_uid: b.uid,
    batch_date_str: b.batchDateStr,
    batch_filename: b.detailFilename,
    channel: b.channel,
    fortnight: b.fortnight,
    is_delinquent: b.isDelinquent,
    retry_count: b.retryCount,
    variant: b.variant,
    effective_date: b.effectiveDate,
    credit_date: b.creditDate,
    total_transactions: b.totalTransactions,
    succeeded_transactions: b.succeededTransactions,
    declared_rejected_transactions: b.declaredRejectedTransactions,
    rejected_rows_count: b.rejectedRowsCount,
    succeeded_rows_count: b.succeededRowsCount ?? 0,
    total_amount_minor: b.totalAmount != null ? BigInt(Math.round(b.totalAmount * 100)).toString() : null,
    rejected_amount_minor: b.rejectedAmount != null ? BigInt(Math.round(b.rejectedAmount * 100)).toString() : null,
    succeeded_amount_minor: b.succeededAmount != null ? BigInt(Math.round(b.succeededAmount * 100)).toString() : null,
    itemized_succeeded_amount_minor:
      b.itemizedSucceededAmount != null
        ? BigInt(Math.round(b.itemizedSucceededAmount * 100)).toString()
        : null,
    status: b.status,
    pending_reason: b.pendingReason,
    credit_mov_uid: b.creditMovUid,
    reversals_mov_uids: b.reversalsMovUids,
    is_active: true,
  }));

  for (let i = 0; i < batchInserts.length; i += CHUNK_SIZE) {
    const chunk = batchInserts.slice(i, i + CHUNK_SIZE);
    const { error: batchErr } = await supabase
      .from("recon_bg_batches")
      .upsert(chunk, { onConflict: "account_id,batch_uid" });
    if (batchErr) {
      console.error("Error upserting recon_bg_batches:", batchErr);
      throw batchErr;
    }
  }

  // 3. Sync Yappy Batches (soft-delete obsolete snapshot rows first)
  const { error: deactYBatchErr } = await supabase
    .from("recon_bg_yappy_batches")
    .update({ is_active: false })
    .eq("account_id", accountId);
  if (deactYBatchErr) {
    console.error("Error deactivating stale recon_bg_yappy_batches:", deactYBatchErr);
    throw deactYBatchErr;
  }

  const yappyBatchInserts = snapshot.yappyBatches.map((yb) => ({
    account_id: accountId,
    batch_uid: yb.uid,
    credit_date: yb.creditDate,
    transaction_date: yb.transactionDate,
    declared_count: yb.declaredCount,
    report_count: yb.reportCount,
    credit_amount_minor: BigInt(Math.round(yb.creditAmount * 100)).toString(),
    report_amount_minor: yb.reportAmount != null ? BigInt(Math.round(yb.reportAmount * 100)).toString() : null,
    fee_amount_minor: yb.feeAmount != null ? BigInt(Math.round(yb.feeAmount * 100)).toString() : null,
    fee_rate: yb.feeRate,
    status: yb.status,
    pending_reason: yb.pendingReason,
    credit_mov_uid: yb.creditMovUid,
    is_active: true,
  }));

  for (let i = 0; i < yappyBatchInserts.length; i += CHUNK_SIZE) {
    const chunk = yappyBatchInserts.slice(i, i + CHUNK_SIZE);
    const { error: yBatchErr } = await supabase
      .from("recon_bg_yappy_batches")
      .upsert(chunk, { onConflict: "account_id,batch_uid" });
    if (yBatchErr) {
      console.error("Error upserting recon_bg_yappy_batches:", yBatchErr);
      throw yBatchErr;
    }
  }

  // 4. Sync Yappy Lines (soft-delete obsolete snapshot rows first so deleted files / shifted UIDs never leave duplicates)
  const { error: deactYLinesErr } = await supabase
    .from("recon_bg_yappy_lines")
    .update({ is_active: false })
    .eq("account_id", accountId);
  if (deactYLinesErr) {
    console.error("Error deactivating stale recon_bg_yappy_lines:", deactYLinesErr);
    throw deactYLinesErr;
  }

  const yappyLineInserts = snapshot.yappyPayments.map((yp) => ({
    account_id: accountId,
    line_uid: yp.uid,
    posted_date: yp.date,
    posted_time: yp.time,
    reference: yp.reference,
    client_name: yp.clientName,
    phone_number: yp.phoneNumber,
    comment: yp.comment,
    amount_minor: yp.amountMinor.toString(),
    bank_status: yp.bankStatus,
    status: yp.status,
    settlement_batch_uid: yp.batchUid,
    settlement_date: yp.settlementDate,
    is_active: true,
  }));

  for (let i = 0; i < yappyLineInserts.length; i += CHUNK_SIZE) {
    const chunk = yappyLineInserts.slice(i, i + CHUNK_SIZE);
    const { error: yLinesError } = await supabase
      .from("recon_bg_yappy_lines")
      .upsert(chunk, { onConflict: "account_id,line_uid" });
    if (yLinesError) {
      console.error("Error upserting recon_bg_yappy_lines in Edge Function:", yLinesError);
      throw yLinesError;
    }
  }

  // 5. Sync Pending Tasks
  await supabase
    .from("recon_bg_pending_tasks")
    .delete()
    .eq("account_id", accountId);

  const pendingTaskInserts = snapshot.pendingTasks.map((pt) => ({
    account_id: accountId,
    task_type: pt.taskType,
    missing_item: pt.missingItem,
    details: pt.details,
    affects_uid: pt.affectsUid,
    amount_minor: pt.amount != null ? BigInt(Math.round(pt.amount * 100)).toString() : null,
    is_resolved: false,
  }));

  for (let i = 0; i < pendingTaskInserts.length; i += CHUNK_SIZE) {
    const chunk = pendingTaskInserts.slice(i, i + CHUNK_SIZE);
    await supabase.from("recon_bg_pending_tasks").insert(chunk);
  }

  // 6. Sync Audit Alerts
  await supabase
    .from("recon_bg_audit_alerts")
    .delete()
    .eq("account_id", accountId);

  const alertInserts = snapshot.alerts.map((al) => {
    let severity: "info" | "warning" | "error" = "info";
    if (al.includes("[ANOMALIA]") || al.includes("[CONFLICTO DE SNAPSHOT]")) {
      severity = "error";
    } else if (
      al.includes("[REINTENTO]") ||
      al.includes("[CADENA DE SALDO]") ||
      al.includes("[ASIGNACION SIN DESTINO]")
    ) {
      severity = "warning";
    }

    return {
      account_id: accountId,
      severity,
      message: al,
    };
  });

  for (let i = 0; i < alertInserts.length; i += CHUNK_SIZE) {
    const chunk = alertInserts.slice(i, i + CHUNK_SIZE);
    await supabase.from("recon_bg_audit_alerts").insert(chunk);
  }

  // 7. Sync Voluntary Inflows (Regular statement transactions) into recon_transactions
  // Allows UI reporting, date filtering, KPI totals, and export for Banco General.
  // upload_id is nullable (migration 20260908180000) so multi-file BG snapshots do
  // not couple all account transactions to a single upload row.
  const incomingTxnInserts = snapshot.incoming.map((inc) => {
    const isNonLoan = inc.category === "non_loan" || inc.status === "non_loan";
    const kind = isNonLoan ? "non_loan" : "loan_inflow";
    const state = isNonLoan
      ? "non_loan"
      : inc.status === "received" || inc.channel === "Deposit"
        ? "confirmed"
        : "pending";

    const ref = inc.detectedLoanRef
      ? inc.transferReference
        ? `${inc.detectedLoanRef} · ${inc.transferReference}`
        : inc.detectedLoanRef
      : inc.paymentReference || inc.transferReference || inc.loanRef || null;

    return {
      account_id: accountId,
      posted_at: inc.date,
      code: mapChannelToCode(inc.channel),
      description: inc.description,
      debit_minor: 0,
      credit_minor: inc.amountMinor.toString(),
      balance_minor: null,
      currency: "USD",
      payer_name_raw: inc.counterpart || inc.payerName || null,
      rail_native_ref: ref,
      kind,
      state,
      row_hash: `${accountId}|bg_incoming|${inc.uid}`,
    };
  });

  for (let i = 0; i < incomingTxnInserts.length; i += CHUNK_SIZE) {
    const chunk = incomingTxnInserts.slice(i, i + CHUNK_SIZE);
    const { error: incError } = await supabase
      .from("recon_transactions")
      .upsert(chunk, { onConflict: "account_id,row_hash" });
    if (incError) {
      console.error("Error upserting recon_transactions for BG incoming in Edge Function:", incError);
      throw incError;
    }
  }

  // 8. Sync Consolidated Yappy Deposits from Statements into recon_transactions
  // Ensures DEPOSITO YAPPY sums into confirmed loan inflows with a canonical, deterministic row_hash.
  const yappyTxnInserts = snapshot.yappyBatches.map((yb) => ({
    account_id: accountId,
    posted_at: yb.creditDate,
    code: "DEPOSITO_YAPPY",
    description: `DEPOSITO YAPPY (${yb.declaredCount ?? yb.reportCount ?? 0} transacciones)`,
    debit_minor: 0,
    credit_minor: BigInt(Math.round(yb.creditAmount * 100)).toString(),
    balance_minor: null,
    currency: "USD",
    payer_name_raw: "YAPPY",
    rail_native_ref: yb.uid,
    kind: "loan_inflow",
    state: "confirmed",
    row_hash: `${accountId}|bg_yappy_dep|${yb.uid}`,
  }));

  for (let i = 0; i < yappyTxnInserts.length; i += CHUNK_SIZE) {
    const chunk = yappyTxnInserts.slice(i, i + CHUNK_SIZE);
    const { error: ypError } = await supabase
      .from("recon_transactions")
      .upsert(chunk, { onConflict: "account_id,row_hash" });
    if (ypError) {
      console.error("Error upserting recon_transactions for BG yappy deposits in Edge Function:", ypError);
      throw ypError;
    }
  }

  // 9. Sync Consolidated ACH Collection Batches into recon_transactions
  // Ensures settled/approved ACH batches sum into loan inflows (total captado en el día) with a canonical, deterministic row_hash.
  const achBatchTxnInserts = snapshot.batches
    .filter((b) => {
      const amount = b.succeededAmount ?? b.itemizedSucceededAmount ?? 0;
      return amount > 0;
    })
    .map((b) => {
      const isSettled = b.status === "settled" || b.status === "settled_no_reversals";
      const amount = isSettled
        ? (b.succeededAmount ?? b.itemizedSucceededAmount ?? 0)
        : (b.itemizedSucceededAmount ?? b.succeededAmount ?? 0);
      const amountMinor = BigInt(Math.round(amount * 100));
      const postedAt =
        b.creditDate ||
        b.effectiveDate ||
        (b.batchDateStr && b.batchDateStr.length === 8
          ? `${b.batchDateStr.slice(0, 4)}-${b.batchDateStr.slice(4, 6)}-${b.batchDateStr.slice(6, 8)}`
          : new Date().toISOString().slice(0, 10));

      const count = b.succeededTransactions ?? b.succeededRowsCount ?? 0;
      const desc = b.batchName
        ? `LOTE ACH - ${b.batchName} (${count} exitosas)`
        : `LOTE ACH ${b.batchDateStr} (${count} exitosas)`;

      return {
        account_id: accountId,
        posted_at: postedAt,
        code: "COBRO_ACH",
        description: desc,
        debit_minor: 0,
        credit_minor: amountMinor.toString(),
        balance_minor: null,
        currency: "USD",
        payer_name_raw: "BANCO GENERAL - LOTE ACH",
        rail_native_ref: b.uid,
        kind: "loan_inflow",
        state: isSettled ? "confirmed" : "pending",
        row_hash: `${accountId}|bg_ach_batch|${b.uid}`,
      };
    });

  for (let i = 0; i < achBatchTxnInserts.length; i += CHUNK_SIZE) {
    const chunk = achBatchTxnInserts.slice(i, i + CHUNK_SIZE);
    const { error: achError } = await supabase
      .from("recon_transactions")
      .upsert(chunk, { onConflict: "account_id,row_hash" });
    if (achError) {
      console.error("Error upserting recon_transactions for BG ACH batches in Edge Function:", achError);
      throw achError;
    }
  }

  return {
    batchesUpserted: batchInserts.length,
    yappyBatchesUpserted: yappyBatchInserts.length,
    yappyLinesUpserted: yappyLineInserts.length,
    coverageDaysUpserted: coverageInserts.length,
    pendingTasksUpserted: pendingTaskInserts.length,
    alertsUpserted: alertInserts.length,
    incomingUpserted: incomingTxnInserts.length,
    yappyDepositsUpserted: yappyTxnInserts.length,
    achBatchesUpserted: achBatchTxnInserts.length,
  };
}

export function mapChannelToCode(channel: string): string {
  switch (channel) {
    case "BG Transfer (online banking)":
      return "TRANSF_ONLINE";
    case "BG Transfer (mobile banking)":
      return "TRANSF_MOVIL";
    case "ACH Xpress":
      return "ACH_XPRESS";
    case "Interbank ACH":
      return "ACH";
    case "Deposit":
      return "DEPOSITO";
    default:
      return "CREDITO";
  }
}

export async function fetchManualAssignments(
  supabase: SupabaseClient,
  accountId: string,
): Promise<Map<string, BgManualAssignment>> {
  const { data, error } = await supabase
    .from("recon_manual_assignments")
    .select("target_uid, category, notes, payer_name, loan_ref")
    .eq("account_id", accountId);

  const map = new Map<string, BgManualAssignment>();
  if (error || !data) return map;

  for (const row of data) {
    map.set(row.target_uid, {
      category: row.category as BgAssignmentCategory,
      notes: row.notes || null,
      payerName: (row as { payer_name?: string | null }).payer_name || null,
      loanRef: (row as { loan_ref?: string | null }).loan_ref || null,
    });
  }
  return map;
}
