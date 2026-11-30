"use client";

import React from "react";

import { LOAN_COLS } from "@/lib/portfolio/board-compute";

import { SectionHeader } from "./SectionHeader";

export interface CohortRow {
  lab: string;
  gestion: string;
  order: number;
  count: number;
  bal: number;
  d30: number;
  d90: number;
  ids: string[];
}

interface CohortsProps {
  cohorts: CohortRow[];
  getLoanRow: (id: string) => (string | number)[];
  onTriggerModal: (
    title: string,
    subtitle: string,
    cols: string[],
    rows: (string | number)[][],
    fname: string,
  ) => void;
}

export function Cohorts({
  cohorts,
  getLoanRow,
  onTriggerModal,
}: CohortsProps) {
  const fmtMoney = (x: number) =>
    "$" + Math.round(x || 0).toLocaleString("en-US");
  const fmtPct = (x: number, d = 1) => (x || 0).toFixed(d) + "%";

  return (
    <section className="pt-2">
      <SectionHeader
        index="06"
        title="Cosechas por periodo de desembolso"
        description="Corte de gestión: junio 2025. Clic en el número de préstamos abre la lista."
      />

      <div className="board-card overflow-x-auto p-5">
        {cohorts.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[var(--b-line)] bg-[var(--b-surface-raised)]/60 px-4 py-4 text-center text-[11.5px] text-[var(--b-muted)]">
            Sin cosechas para los filtros elegidos.
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--b-line)] text-[10.5px] font-semibold tracking-[0.04em] text-[var(--b-muted2)] uppercase">
                <th className="px-2.5 py-2">Periodo</th>
                <th className="px-2.5 py-2">Gestión</th>
                <th className="px-2.5 py-2 text-right">Préstamos</th>
                <th className="px-2.5 py-2 text-right">Saldo</th>
                <th className="px-2.5 py-2 text-right">CeR 30+</th>
                <th className="px-2.5 py-2 text-right">CeR 90+</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--b-line-subtle)]">
              {cohorts.map((c) => (
                <tr
                  key={c.lab}
                  className="transition-colors hover:bg-[var(--b-surface-raised)]/65"
                >
                  <td className="px-2.5 py-2.5 font-semibold text-[var(--b-ink)]">
                    {c.lab}
                  </td>
                  <td className="px-2.5 py-2.5">
                    <span
                      className={`inline-block rounded-full px-2.5 py-[2px] text-[10px] font-semibold ${
                        c.gestion === "Anterior"
                          ? "border border-[#3D3354] bg-[#241E33] text-[#C9C0DA]"
                          : "border border-[#A855F7]/35 bg-[#620494]/35 text-[#E8D0FA]"
                      }`}
                    >
                      {c.gestion}
                    </span>
                  </td>
                  <td className="px-2.5 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        onTriggerModal(
                          `Cosecha ${c.lab}`,
                          `${c.count} préstamos · ${fmtMoney(c.bal)}`,
                          LOAN_COLS,
                          c.ids.map(getLoanRow),
                          `cosecha_${c.lab.replace(/\W+/g, "_")}`,
                        )
                      }
                      className="cursor-pointer font-semibold text-[#D9B8F0] underline decoration-dotted underline-offset-[3px] transition hover:text-white"
                    >
                      {c.count.toLocaleString("en-US")}
                    </button>
                  </td>
                  <td className="px-2.5 py-2.5 text-right text-[var(--b-ink)]">
                    {fmtMoney(c.bal)}
                  </td>
                  <td className="px-2.5 py-2.5 text-right text-[var(--b-ink)]">
                    {c.bal > 0 ? fmtPct((c.d30 / c.bal) * 100, 0) : "—"}
                  </td>
                  <td className="px-2.5 py-2.5 text-right text-[var(--b-ink)]">
                    {c.bal > 0 ? fmtPct((c.d90 / c.bal) * 100, 0) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
