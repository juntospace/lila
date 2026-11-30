"use client";

import React from "react";

import {
  BASE_SALDO_LABELS,
  type BaseSaldo,
  type PeriodPreset,
} from "@/lib/portfolio/board-compute";

import { SectionHeader } from "./SectionHeader";

interface KpiRowProps {
  asof: string;
  policyVersion?: string;
  baseSaldo?: BaseSaldo;
  period?: PeriodPreset;
  totalBal: number;
  totalCount: number;
  cer30Pct: number;
  cer90Pct: number;
  recoveredJun25: number;
  sentToProvision?: number;
  deltaCer30: number | null;
  deltaLabel: string;
}

const PERIOD_SCOPE_LABELS: Record<PeriodPreset, string> = {
  todo: "histórico",
  anio: "último año",
  mes: "último mes",
  semana: "última sem.",
  rango: "rango",
};

type StatusTone = "good" | "warn" | "bad" | "neutral";

const TONE_STYLES: Record<
  StatusTone,
  { bar: string; dot: string; label: string }
> = {
  good: {
    bar: "bg-[var(--b-good)]",
    dot: "bg-[var(--b-good)]",
    label: "Saludable",
  },
  warn: {
    bar: "bg-[var(--b-warn)]",
    dot: "bg-[var(--b-warn)]",
    label: "Alerta",
  },
  bad: {
    bar: "bg-[var(--b-bad)]",
    dot: "bg-[var(--b-bad)]",
    label: "Crítico",
  },
  neutral: {
    bar: "bg-[#9333EA]",
    dot: "bg-[#A855F7]",
    label: "Informativo",
  },
};

function getRagTone(v: number, greenLimit: number, amberLimit: number): StatusTone {
  if (v <= greenLimit) return "good";
  if (v <= amberLimit) return "warn";
  return "bad";
}

export function KpiRow({
  asof,
  baseSaldo = "total",
  period = "todo",
  totalBal,
  totalCount,
  cer30Pct,
  cer90Pct,
  recoveredJun25,
  sentToProvision = 0,
  deltaCer30,
  deltaLabel,
}: KpiRowProps) {
  const baseLabel = BASE_SALDO_LABELS[baseSaldo];
  const periodScope = PERIOD_SCOPE_LABELS[period] ?? "histórico";
  const fmtMoney = (x: number) =>
    "$" + Math.round(x || 0).toLocaleString("en-US");
  const fmtPct = (x: number, d = 1) => (x || 0).toFixed(d) + "%";

  const cer30Tone = getRagTone(cer30Pct, 15, 28);
  const cer90Tone = getRagTone(cer90Pct, 8, 18);

  const cards: Array<{
    name: string;
    value: string;
    sub: string;
    tone: StatusTone;
    statusText?: string;
    delta?: React.ReactNode;
  }> = [
    {
      name: "Saldo abierto",
      value: fmtMoney(totalBal),
      sub: `${totalCount.toLocaleString("en-US")} préstamos · ${baseLabel}`,
      tone: "neutral",
    },
    {
      name: "CeR 30+",
      value: fmtPct(cer30Pct),
      sub: `atraso >30d · ${baseLabel}`,
      tone: cer30Tone,
      statusText: TONE_STYLES[cer30Tone].label,
      delta:
        deltaCer30 !== null ? (
          <div
            className={`mt-1 text-[11px] font-semibold ${
              Math.abs(deltaCer30) < 0.05
                ? "text-[var(--b-muted)]"
                : deltaCer30 < 0
                  ? "text-[var(--b-good-text)]"
                  : "text-[var(--b-bad-text)]"
            }`}
          >
            {deltaCer30 < -0.05 ? "▼" : deltaCer30 > 0.05 ? "▲" : "—"}{" "}
            {Math.abs(deltaCer30).toFixed(1)}pp {deltaLabel}
          </div>
        ) : null,
    },
    {
      name: "CeR 90+",
      value: fmtPct(cer90Pct),
      sub: `deterioro >90d · ${baseLabel}`,
      tone: cer90Tone,
      statusText: TONE_STYLES[cer90Tone].label,
    },
    {
      name: "Recaudado jun-25→",
      value: fmtMoney(recoveredJun25),
      sub: "pagos reales (principal + ingresos)",
      tone: "good",
    },
    {
      name: "Enviado a provisión",
      value: fmtMoney(sentToProvision),
      sub: `traspasos a provisión · ${periodScope}`,
      tone: "neutral",
    },
  ];

  return (
    <section className="pt-2">
      <SectionHeader
        index="01"
        title="Resumen ejecutivo"
        description={`Valores según el segmento, el periodo y la base del saldo seleccionados al ${asof}.`}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
        {cards.map((card) => {
          const t = TONE_STYLES[card.tone];
          return (
            <div
              key={card.name}
              className="board-card relative overflow-hidden px-4 py-[15px] pl-[18px]"
            >
              <div
                className={`absolute inset-y-0 left-0 w-[3px] ${t.bar}`}
                aria-hidden="true"
              />
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--b-muted)]">
                <span>{card.name}</span>
                <span
                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${t.dot}`}
                  title={card.statusText ?? t.label}
                  aria-hidden="true"
                />
                {card.statusText && (
                  <span className="sr-only">({card.statusText})</span>
                )}
              </div>
              <div className="mt-2 mb-0.5 font-board text-[25px] leading-none font-semibold tracking-[-0.02em] text-[var(--b-ink)]">
                {card.value}
              </div>
              {card.delta}
              <div className="mt-1.5 text-[11px] text-[var(--b-muted2)]">
                {card.sub}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
