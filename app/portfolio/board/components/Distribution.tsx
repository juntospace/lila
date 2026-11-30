"use client";

import React, { useState } from "react";

import type { BoardDataset } from "@/lib/portfolio/board";
import {
  BASE_SALDO_LABELS,
  type BaseSaldo,
  LOAN_COLS,
} from "@/lib/portfolio/board-compute";

import { SectionHeader } from "./SectionHeader";

export interface DistributionRow {
  name: string;
  color: string;
  isTotal?: boolean;
  buckets: { count: number; bal: number; ids: string[] }[];
  totalBal: number;
  totalCount: number;
}

interface DistributionProps {
  data: BoardDataset;
  baseSaldo?: BaseSaldo;
  rows: DistributionRow[];
  prov: number;
  totalBal: number;
  getLoanRow: (id: string) => (string | number)[];
  onTriggerModal: (
    title: string,
    subtitle: string,
    cols: string[],
    rows: (string | number)[][],
    fname: string,
  ) => void;
}

const BASIS_HINT: Record<BaseSaldo, string> = {
  total: "principal + interés + mora + cargos",
  capital: "solo capital pendiente (exposición)",
  capital_int: "capital + interés pendiente",
};

/** Buckets 0–3 have bright/warm fills where dark plum ink has higher WCAG contrast */
export function bucketTextColor(bucketIndex: number): string {
  return bucketIndex <= 3 ? "#140F1A" : "#FFFFFF";
}

export function Distribution({
  data: D,
  baseSaldo = "total",
  rows,
  prov,
  totalBal,
  getLoanRow,
  onTriggerModal,
}: DistributionProps) {
  const [tip, setTip] = useState<{
    x: number;
    y: number;
    title: string;
    detail: string;
  } | null>(null);

  const fmtMoney = (x: number) =>
    "$" + Math.round(x || 0).toLocaleString("en-US");
  const fmtPct = (x: number, d = 1) => (x || 0).toFixed(d) + "%";

  return (
    <section className="pt-2">
      <SectionHeader
        index="02"
        title="Distribución de la mora por segmento"
        description="El número es la cantidad de préstamos; el monto al pasar el cursor. Clic en un bloque abre la lista."
      />

      <div className="board-card relative p-5">
        <div className="space-y-2.5">
          {rows.map((row) => (
            <div
              key={row.name}
              className={`grid grid-cols-1 items-center gap-2 md:grid-cols-[190px_1fr] md:gap-3 ${
                row.isTotal
                  ? "mt-3.5 border-t border-[var(--b-line)] pt-3.5"
                  : ""
              }`}
            >
              <div className="flex flex-col text-[12.5px] font-semibold text-[var(--b-ink)]">
                <span className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-[9px] w-[9px] shrink-0 rounded-[3px]"
                    style={{ backgroundColor: row.color }}
                    aria-hidden="true"
                  />
                  <span>{row.name}</span>
                </span>
                <small className="mt-0.5 text-[10.5px] font-normal text-[var(--b-muted2)]">
                  {fmtMoney(row.totalBal)} ·{" "}
                  {row.totalCount.toLocaleString("en-US")} préstamos
                </small>
              </div>

              {/* Gapped rounded stacked bar matching reference .distbar / .blk */}
              <div className="flex h-[30px] w-full gap-[2px] rounded-[5px] bg-[var(--b-surface-inset)] p-[1px]">
                {row.buckets.map((b, bIdx) => {
                  if (row.totalBal <= 0 || b.bal <= 0) return null;
                  const widthPct = (b.bal / row.totalBal) * 100;
                  const title = `${row.name} · ${D.buckets[bIdx]}`;
                  const detail = `${fmtMoney(b.bal)} · ${b.count} préstamos`;
                  return (
                    <button
                      key={bIdx}
                      type="button"
                      onClick={() =>
                        onTriggerModal(
                          title,
                          detail,
                          LOAN_COLS,
                          b.ids.map(getLoanRow),
                          `mora_${D.buckets[bIdx].replace(/\W+/g, "")}`,
                        )
                      }
                      onMouseMove={(e) =>
                        setTip({
                          x: e.clientX + 14,
                          y: e.clientY + 14,
                          title,
                          detail,
                        })
                      }
                      onMouseLeave={() => setTip(null)}
                      style={{
                        width: `${widthPct}%`,
                        backgroundColor: D.bucketColors[bIdx],
                      }}
                      className="flex cursor-pointer items-center justify-center overflow-hidden rounded-[3px] transition-[filter] duration-100 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white"
                      aria-label={`${title}: ${detail}`}
                    >
                      {widthPct >= 4 && (
                        <span
                          className="font-board text-[10px] font-bold"
                          style={{ color: bucketTextColor(bIdx) }}
                        >
                          {b.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Provisioning summary row (.provrow) */}
        <div className="mt-4 flex flex-wrap gap-8 border-t border-[var(--b-line)] pt-3.5">
          <div className="flex flex-col">
            <span className="text-[10px] font-bold tracking-[0.05em] text-[var(--b-muted2)] uppercase">
              Provisión estimada
            </span>
            <span className="mt-0.5 font-board text-[20px] font-semibold text-[var(--b-ink)]">
              {fmtMoney(prov)}
            </span>
            <span className="text-[10.5px] text-[var(--b-muted)]">
              {totalBal > 0 ? fmtPct((prov / totalBal) * 100) : "0%"} de la
              cartera
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold tracking-[0.05em] text-[var(--b-muted2)] uppercase">
              Valor estimado (neto)
            </span>
            <span className="mt-0.5 font-board text-[20px] font-semibold text-[var(--b-ink)]">
              {fmtMoney(totalBal - prov)}
            </span>
            <span className="text-[10.5px] text-[var(--b-muted)]">
              saldo − provisión
            </span>
          </div>
        </div>

        {/* Footnote (.provnote) */}
        <div className="mt-3 text-[10.5px] leading-relaxed text-[var(--b-muted2)]">
          Base del cálculo:{" "}
          <strong className="font-semibold text-[var(--b-muted)]">
            {BASE_SALDO_LABELS[baseSaldo]}
          </strong>{" "}
          ({BASIS_HINT[baseSaldo]}). Tasas de provisión por tramo:{" "}
          {D.buckets
            .map(
              (bName, idx) =>
                `${bName} ${Math.round((D.provRates[idx] ?? 0) * 100)}%`,
            )
            .join(" · ")}
          .
        </div>

        {/* Legend (.legend) */}
        <div className="mt-3 flex flex-wrap gap-x-3.5 gap-y-1.5 text-[11px] text-[var(--b-muted)]">
          {D.buckets.map((bName, i) => (
            <span key={bName} className="inline-flex items-center gap-1.5">
              <i
                className="inline-block h-[10px] w-[10px] rounded-[3px]"
                style={{ backgroundColor: D.bucketColors[i] }}
                aria-hidden="true"
              />
              {bName}
            </span>
          ))}
        </div>

        {/* Floating tooltip matching reference #tip */}
        {tip && (
          <div
            className="pointer-events-none fixed z-50 max-w-[240px] rounded-lg border border-[#3B2F56] bg-[#191526]/95 px-2.5 py-1.5 text-[11.5px] leading-snug text-[#F4EFFA] shadow-[0_10px_24px_-6px_rgba(0,0,0,0.65)]"
            style={{ left: tip.x, top: tip.y }}
          >
            <div className="font-board font-bold text-white">{tip.title}</div>
            <div className="text-[#D9B8F0]">{tip.detail}</div>
            <div className="text-[10.5px] italic text-[var(--b-muted2)]">
              clic para ver la lista
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
