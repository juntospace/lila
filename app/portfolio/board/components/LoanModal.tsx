"use client";

import React, { useEffect, useId, useRef } from "react";
import { Download } from "lucide-react";

import type { PortfolioBucket } from "@/lib/portfolio/types";

import { bucketTextColor } from "./Distribution";

interface LoanModalProps {
  open: boolean;
  title: string;
  subtitle: string;
  cols: string[];
  rows: (string | number)[][];
  filename: string;
  buckets: PortfolioBucket[];
  bucketColors: string[];
  onClose: () => void;
}

const RIGHT_ALIGN_COLS = new Set([
  "Saldo",
  "DPD",
  "Por cobrar",
  "Principal",
  "Ingresos",
  "Total",
  "Cuotas",
  "Monto programado",
  "Programado",
  "Cobrado",
  "% Logro",
]);

const INT_COLS = new Set(["DPD", "Cuotas"]);
const DATE_COLS = new Set(["Liberado"]);

export function LoanModal({
  open,
  title,
  subtitle,
  cols,
  rows,
  filename,
  buckets,
  bucketColors,
  onClose,
}: LoanModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // Sync controlled `open` prop with native top-layer <dialog>.showModal()
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Progressive fallback for light-dismiss when browser lacks <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (
      typeof HTMLDialogElement !== "undefined" &&
      "closedBy" in HTMLDialogElement.prototype
    ) {
      return;
    }

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", handlePointerDown);
    dialog.addEventListener("pointerup", handlePointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", handlePointerDown);
      dialog.removeEventListener("pointerup", handlePointerUp);
    };
  }, []);

  const fmtMoney2 = (x: number) =>
    (x || 0).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const downloadCsv = () => {
    const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      cols.map(q).join(";"),
      ...rows.map((r) => r.map(q).join(";")),
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${filename}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="board-dialog"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        onClose();
      }}
    >
      {/* Modal header (.mhd) */}
      <div className="flex flex-wrap items-center gap-3 border-b border-[#2A223B] px-5 py-4">
        <div className="min-w-0">
          <h1
            id={titleId}
            className="font-board text-[15.5px] font-semibold text-[#F4EFFA]"
          >
            {title}
          </h1>
          <p className="mt-0.5 text-[11.5px] text-[#B5ACC5]">{subtitle}</p>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={downloadCsv}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#620494] bg-[#620494] px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:border-[#7A14B2] hover:bg-[#7A14B2]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Descargar CSV (Excel)
          </button>
          <form method="dialog">
            <button
              type="submit"
              autoFocus
              className="cursor-pointer rounded-lg border border-[#342A4A] bg-[#1B1728] px-3 py-1.5 text-[11.5px] font-semibold text-[#F4EFFA] transition hover:border-[#4C3D6B] hover:bg-[#241E35]"
            >
              Cerrar
            </button>
          </form>
        </div>
      </div>

      {/* Scrollable table body (.mbody) */}
      <div className="overflow-auto px-5 pt-1.5 pb-5">
        <table className="w-full border-collapse text-left text-[12px] [font-variant-numeric:tabular-nums]">
          <thead>
            <tr className="text-[10px] font-bold tracking-[0.04em] text-[#8F85A3] uppercase">
              {cols.map((col, idx) => (
                <th
                  key={idx}
                  className={`sticky top-0 border-b border-[#2A223B] bg-[#13111C] px-2.5 py-2.5 ${
                    RIGHT_ALIGN_COLS.has(col) || idx === cols.length - 1
                      ? "text-right"
                      : ""
                  }`}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#201930]">
            {rows.map((r, rIdx) => (
              <tr
                key={rIdx}
                className="transition-colors hover:bg-[#1B1728]/70"
              >
                {r.map((val, cIdx) => {
                  const colName = cols[cIdx];
                  const isLast = cIdx === r.length - 1;
                  const isNum = typeof val === "number";
                  let text = String(val ?? "");
                  if (isNum) {
                    text = INT_COLS.has(colName)
                      ? Math.round(val).toLocaleString("en-US")
                      : fmtMoney2(val);
                  }
                  if (colName === "Tramo") {
                    const bIdx = buckets.indexOf(
                      String(val) as PortfolioBucket,
                    );
                    const bg = bIdx >= 0 ? bucketColors[bIdx] : "#620494";
                    const fg = bIdx >= 0 ? bucketTextColor(bIdx) : "#FFFFFF";
                    return (
                      <td
                        key={cIdx}
                        className={`px-2.5 py-2 align-middle ${
                          isLast ? "text-right" : ""
                        }`}
                      >
                        <span
                          style={{ backgroundColor: bg, color: fg }}
                          className="inline-block rounded-full px-2.5 py-[3px] text-[10px] font-semibold whitespace-nowrap"
                        >
                          {text}
                        </span>
                      </td>
                    );
                  }
                  return (
                    <td
                      key={cIdx}
                      className={`px-2.5 py-2 align-middle text-[#F4EFFA] ${
                        RIGHT_ALIGN_COLS.has(colName) || isNum
                          ? "text-right whitespace-nowrap"
                          : DATE_COLS.has(colName)
                            ? "whitespace-nowrap text-[#B5ACC5]"
                            : ""
                      }`}
                    >
                      {text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </dialog>
  );
}
