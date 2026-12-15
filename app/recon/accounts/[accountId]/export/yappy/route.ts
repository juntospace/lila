import { NextResponse } from "next/server";
import * as XLSX from "xlsx";

import { requirePermission } from "@/lib/auth/guard";
import {
  sanitizeFilenamePart,
  sanitizeSpreadsheetCell,
} from "@/lib/export-sanitize";
import { toSpanishYappyStatus } from "@/lib/recon/bg/formatters";
import type { BgYappyStatus } from "@/lib/recon/bg/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ accountId: string }> },
) {
  await requirePermission("recon:export");
  const { accountId } = await params;
  const url = new URL(request.url);

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const rawFrom = url.searchParams.get("from");
  const rawTo = url.searchParams.get("to");
  const rawDate = url.searchParams.get("date");
  const validFrom = rawFrom && DATE_RE.test(rawFrom) ? rawFrom : null;
  const validTo = rawTo && DATE_RE.test(rawTo) ? rawTo : null;
  const validDate = rawDate && DATE_RE.test(rawDate) ? rawDate : null;
  const YAPPY_STATUSES = ["received", "pending", "in_transit", "anomaly", "other"] as const;
  type YappyStatusFilter = (typeof YAPPY_STATUSES)[number];

  const statusParam = url.searchParams.get("status") ?? "all";
  const statusFilter: YappyStatusFilter | "all" = (YAPPY_STATUSES as readonly string[]).includes(statusParam)
    ? (statusParam as YappyStatusFilter)
    : "all";

  const supabase = await createSupabaseServerClient();

  const { data: account, error: acctErr } = await supabase
    .from("bank_accounts")
    .select("id, rail, account_number, holder_name, currency")
    .eq("id", accountId)
    .single();

  if (acctErr || !account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  type YappyRow = {
    posted_date: string;
    posted_time: string | null;
    reference: string;
    client_name: string | null;
    phone_number: string | null;
    comment: string | null;
    amount_minor: string | number | bigint;
    bank_status: string;
    status: string;
    settlement_batch_uid: string | null;
    settlement_date: string | null;
  };

  const PAGE = 1000;
  const SAFETY_CAP = 200_000;
  const lines: YappyRow[] = [];
  let cursor = 0;

  while (cursor < SAFETY_CAP) {
    let q = supabase
      .from("recon_bg_yappy_lines")
      .select(
        "posted_date, posted_time, reference, client_name, phone_number, comment, amount_minor, bank_status, status, settlement_batch_uid, settlement_date",
      )
      .eq("account_id", accountId)
      .eq("is_active", true)
      .order("posted_date", { ascending: false })
      .order("line_uid", { ascending: false })
      .range(cursor, cursor + PAGE - 1);

    if (validDate) {
      q = q.eq("posted_date", validDate);
    } else {
      if (validFrom) q = q.gte("posted_date", validFrom);
      if (validTo) q = q.lte("posted_date", validTo);
    }

    if (statusFilter !== "all") {
      q = q.eq("status", statusFilter);
    }

    const { data, error } = await q;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data || data.length === 0) break;

    lines.push(...(data as unknown as YappyRow[]));
    if (data.length < PAGE) break;
    cursor += PAGE;
  }

  const sheetData = lines.map((r) => {
    const amountNum = Number(r.amount_minor) / 100;
    return {
      Fecha: r.posted_date,
      Hora: r.posted_time || "",
      Referencia: sanitizeSpreadsheetCell(r.reference),
      Cliente: sanitizeSpreadsheetCell(r.client_name || ""),
      Celular: sanitizeSpreadsheetCell(r.phone_number || ""),
      Comentario: sanitizeSpreadsheetCell(r.comment || ""),
      Monto: amountNum,
      "Estado Banco": sanitizeSpreadsheetCell(r.bank_status),
      Conciliación: toSpanishYappyStatus(r.status as BgYappyStatus),
      "Fecha Liquidación": r.settlement_date || "",
      "Lote / Batch": sanitizeSpreadsheetCell(r.settlement_batch_uid || ""),
    };
  });

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(sheetData, {
    header: [
      "Fecha",
      "Hora",
      "Referencia",
      "Cliente",
      "Celular",
      "Comentario",
      "Monto",
      "Estado Banco",
      "Conciliación",
      "Fecha Liquidación",
      "Lote / Batch",
    ],
  });

  worksheet["!cols"] = [
    { wch: 12 }, // Fecha
    { wch: 10 }, // Hora
    { wch: 22 }, // Referencia
    { wch: 30 }, // Cliente
    { wch: 14 }, // Celular
    { wch: 28 }, // Comentario
    { wch: 12 }, // Monto
    { wch: 14 }, // Estado Banco
    { wch: 14 }, // Conciliación
    { wch: 16 }, // Fecha Liquidación
    { wch: 20 }, // Lote
  ];

  XLSX.utils.book_append_sheet(workbook, worksheet, "Transacciones Yappy");

  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;

  const stamp =
    validDate ||
    (validFrom ? `${validFrom}_a_${validTo || "hoy"}` : new Date().toISOString().slice(0, 10));
  const safeAccountNumber = sanitizeFilenamePart(account.account_number, "account");
  const filename = `yappy-transacciones-${safeAccountNumber}-${stamp}.xlsx`;

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
