"use client";

import React, { useState } from "react";

import {
  type CollectSeriesResult,
  EXP_COLS,
  PAY_COLS,
} from "@/lib/portfolio/board-compute";

import { SectionHeader } from "./SectionHeader";

interface CollectionsProps {
  series: CollectSeriesResult;
  granNote: string;
  onTriggerModal: (
    title: string,
    subtitle: string,
    cols: string[],
    rows: (string | number)[][],
    fname: string,
  ) => void;
}

function fmtK(v: number): string {
  const n = v || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return Math.round(n / 1e3) + "k";
  return String(Math.round(n));
}

function shortLab(l: string): string {
  const q = /^(\d{4})-Q(\d)$/.exec(l);
  if (q) return `T${q[2]}/${q[1].slice(2)}`;
  const m = /^(\d{4})-(\d{2})$/.exec(l);
  if (m) return `${m[2]}/${m[1].slice(2)}`;
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(l);
  if (d) return `${d[3]}/${d[2]}`;
  return l;
}

export function Collections({
  series,
  granNote,
  onTriggerModal,
}: CollectionsProps) {
  const [tip, setTip] = useState<{
    x: number;
    y: number;
    title: string;
    lines: string[];
    hint: string;
  } | null>(null);

  const fmtMoney = (x: number) =>
    "$" + Math.round(x || 0).toLocaleString("en-US");

  const {
    buckets,
    totalCollected,
    totalScheduled,
    totalProvision = 0,
    efficiencyPct,
  } = series;

  const hasExp = totalScheduled > 0 || buckets.some((b) => b.sched > 0);

  const effTone =
    efficiencyPct === null
      ? { text: "text-[var(--b-muted)]", label: "Sin base" }
      : efficiencyPct >= 85
        ? { text: "text-[var(--b-good-text)]", label: "En meta" }
        : efficiencyPct >= 60
          ? { text: "text-[var(--b-warn-text)]", label: "Moderada" }
          : { text: "text-[var(--b-bad-text)]", label: "Bajo meta" };

  // SVG dimensions
  const width = 880;
  const height = 264;
  const padL = 56;
  const padR = 20;
  const padT = 24;
  const padB = 48;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxY = Math.max(
    1,
    ...buckets.map((b) => Math.max(b.total, hasExp ? b.sched : 0)),
  );

  const n = buckets.length;
  const stepX = n > 0 ? plotW / n : plotW;
  const barW = Math.min(40, Math.max(8, stepX * 0.6));
  const showBarTotals = n <= 18;
  const rotateLabels = n > 10;

  const yPos = (val: number) => padT + plotH - (val / maxY) * plotH;

  const schedPoints = buckets.map((b, i) => {
    const cx = padL + i * stepX + stepX / 2;
    const cy = yPos(b.sched);
    return { cx, cy, b };
  });

  const polylinePoints = schedPoints
    .map((p) => `${p.cx.toFixed(1)},${p.cy.toFixed(1)}`)
    .join(" ");

  return (
    <section className="pt-2">
      <SectionHeader
        index="04"
        title="Recaudación: cobrado vs. programado"
        description="Barras = cobrado (principal + ingresos). Línea punteada = programado aproximado. Clic en una barra o punto para ver el detalle."
        rightSlot={
          granNote ? (
            <span className="rounded-full border border-[#E8A849]/35 bg-[#231A0E] px-2.5 py-0.5 text-[11px] font-medium text-[#F5D6A3]">
              {granNote}
            </span>
          ) : undefined
        }
      />

      <div className="board-card relative p-5">
        {/* SVG Chart */}
        {buckets.length > 0 ? (
          <div className="overflow-x-auto">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="block h-auto w-full min-w-[600px] select-none overflow-visible"
            >
              {/* Horizontal grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                const val = maxY * t;
                const y = yPos(val);
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={width - padR}
                      y2={y}
                      stroke="#251E35"
                      strokeDasharray={t === 0 ? undefined : "3 3"}
                    />
                    <text
                      x={padL - 8}
                      y={y + 3}
                      textAnchor="end"
                      fontSize="10"
                      fill="#8F85A3"
                    >
                      ${fmtK(val)}
                    </text>
                  </g>
                );
              })}

              {/* Stacked Bars (Principal #8B2FC9 + Ingresos #D9B8F0 with 2px gap) */}
              {buckets.map((b, i) => {
                const cx = padL + i * stepX + stepX / 2;
                const x = cx - barW / 2;
                const prinH = (b.prin / maxY) * plotH;
                const incH = (b.inc / maxY) * plotH;
                const gap = prinH > 1 && incH > 1 ? 2 : 0;
                const yPrin = padT + plotH - prinH;
                const yInc = yPrin - incH - gap;
                const barTop = padT + plotH - prinH - incH - gap;
                const showLabel =
                  n <= 24 || i % Math.ceil(n / 20) === 0 || i === n - 1;
                const logro =
                  b.sched > 0 ? `${Math.round((b.total / b.sched) * 100)}%` : "—";
                const labelText = shortLab(b.key);

                return (
                  <g key={b.key}>
                    {b.total > 0 && (
                      <g
                        className="cursor-pointer transition-[filter] hover:brightness-115"
                        onClick={() =>
                          onTriggerModal(
                            `Cobrado · ${labelText}`,
                            `Total: ${fmtMoney(b.total)} (Principal ${fmtMoney(b.prin)} + Ingresos ${fmtMoney(b.inc)})`,
                            PAY_COLS,
                            b.payDrillRows,
                            `cobrado_${b.key.replace(/\W+/g, "_")}`,
                          )
                        }
                        onMouseMove={(e) =>
                          setTip({
                            x: e.clientX + 14,
                            y: e.clientY + 14,
                            title: labelText,
                            lines: [
                              `Cobrado: ${fmtMoney(b.total)}`,
                              `Principal: ${fmtMoney(b.prin)} · Ingresos: ${fmtMoney(b.inc)}`,
                              `Programado: ${fmtMoney(b.sched)} · Logro ${logro}`,
                            ],
                            hint: "clic para ver cobros por préstamo",
                          })
                        }
                        onMouseLeave={() => setTip(null)}
                      >
                        {prinH > 0 && (
                          <rect
                            x={x}
                            y={yPrin}
                            width={barW}
                            height={Math.max(0, prinH)}
                            fill="#8B2FC9"
                            rx={2}
                          />
                        )}
                        {incH > 0 && (
                          <rect
                            x={x}
                            y={yInc}
                            width={barW}
                            height={Math.max(0, incH)}
                            fill="#D9B8F0"
                            rx={2}
                          />
                        )}
                      </g>
                    )}

                    {showBarTotals && b.total > 0 && (
                      <text
                        x={cx}
                        y={Math.max(12, barTop - 5)}
                        textAnchor="middle"
                        fontSize="9"
                        fontWeight="600"
                        fill="#E8DDF5"
                        className="pointer-events-none"
                      >
                        {fmtK(b.total)}
                      </text>
                    )}

                    {showLabel && (
                      <text
                        x={cx}
                        y={height - 12}
                        textAnchor={rotateLabels ? "end" : "middle"}
                        fontSize="9.5"
                        fill="#8F85A3"
                        transform={
                          rotateLabels
                            ? `rotate(-35 ${cx} ${height - 12})`
                            : undefined
                        }
                      >
                        {labelText}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Dashed line for Scheduled */}
              {hasExp && schedPoints.length > 1 && (
                <polyline
                  fill="none"
                  stroke="#F4EFFA"
                  strokeOpacity={0.85}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  points={polylinePoints}
                  className="pointer-events-none"
                />
              )}

              {/* Clickable points for Scheduled */}
              {hasExp &&
                schedPoints.map(({ cx, cy, b }) => {
                  const labelText = shortLab(b.key);
                  const logro =
                    b.sched > 0
                      ? `${Math.round((b.total / b.sched) * 100)}%`
                      : "—";
                  return b.sched > 0 ? (
                    <circle
                      key={`sched-${b.key}`}
                      cx={cx}
                      cy={cy}
                      r={4}
                      fill="#13111C"
                      stroke="#FF6F16"
                      strokeWidth={2}
                      className="cursor-pointer transition-all hover:r-[5.5] hover:stroke-white"
                      onClick={() =>
                        onTriggerModal(
                          `Programado · ${labelText}`,
                          `Total programado: ${fmtMoney(b.sched)} (${b.expDrillRows.length} préstamos)`,
                          EXP_COLS,
                          b.expDrillRows,
                          `programado_${b.key.replace(/\W+/g, "_")}`,
                        )
                      }
                      onMouseMove={(e) =>
                        setTip({
                          x: e.clientX + 14,
                          y: e.clientY + 14,
                          title: `Programado · ${labelText}`,
                          lines: [
                            `Programado: ${fmtMoney(b.sched)}`,
                            `Cobrado: ${fmtMoney(b.total)} · Logro ${logro}`,
                          ],
                          hint: "clic para ver cuotas programadas",
                        })
                      }
                      onMouseLeave={() => setTip(null)}
                    />
                  ) : null;
                })}
            </svg>
          </div>
        ) : (
          <div className="rounded-[10px] border border-dashed border-[var(--b-line)] bg-[var(--b-surface-raised)]/60 px-4 py-4 text-center text-[11.5px] text-[var(--b-muted)]">
            No hay cobros ni cuotas programadas en la ventana seleccionada.
          </div>
        )}

        {/* Legend (.legend) */}
        <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] text-[var(--b-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <i
              className="inline-block h-[10px] w-[10px] rounded-[3px] bg-[#8B2FC9]"
              aria-hidden="true"
            />
            Principal
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i
              className="inline-block h-[10px] w-[10px] rounded-[3px] bg-[#D9B8F0]"
              aria-hidden="true"
            />
            Ingresos (interés + mora + cargos)
          </span>
          {hasExp && (
            <span className="inline-flex items-center gap-1.5">
              <i
                className="inline-block w-4 border-t-2 border-dashed border-[#F4EFFA]"
                aria-hidden="true"
              />
              Programado (aprox.)
            </span>
          )}
        </div>

        {/* Summary Strip (.provrow) */}
        <div className="mt-4 flex flex-wrap gap-x-9 gap-y-4 border-t border-[var(--b-line)] pt-3.5">
          <div className="flex flex-col">
            <span className="text-[10px] font-bold tracking-[0.05em] text-[var(--b-muted2)] uppercase">
              Cobrado en el periodo
            </span>
            <span className="mt-0.5 font-board text-[20px] font-semibold text-[var(--b-ink)]">
              {fmtMoney(totalCollected)}
            </span>
            <span className="text-[10.5px] text-[var(--b-muted)]">
              principal + ingresos reales
            </span>
          </div>

          {hasExp && (
            <>
              <div className="flex flex-col">
                <span className="text-[10px] font-bold tracking-[0.05em] text-[var(--b-muted2)] uppercase">
                  Programado (aprox.)
                </span>
                <span className="mt-0.5 font-board text-[20px] font-semibold text-[var(--b-ink)]">
                  {fmtMoney(totalScheduled)}
                </span>
                <span className="text-[10.5px] text-[var(--b-muted)]">
                  cuotas proyectadas
                </span>
              </div>

              <div className="flex flex-col">
                <span className="text-[10px] font-bold tracking-[0.05em] text-[var(--b-muted2)] uppercase">
                  Eficiencia de cobro
                </span>
                <span
                  className={`mt-0.5 font-board text-[20px] font-semibold ${effTone.text}`}
                >
                  {efficiencyPct !== null
                    ? `${Math.round(efficiencyPct)}%`
                    : "—"}
                </span>
                <span className="text-[10.5px] text-[var(--b-muted)]">
                  cobrado ÷ programado · {effTone.label}
                </span>
              </div>
            </>
          )}

          <div className="flex flex-col">
            <span className="text-[10px] font-bold tracking-[0.05em] text-[var(--b-muted2)] uppercase">
              Enviado a provisión
            </span>
            <span className="mt-0.5 font-board text-[20px] font-semibold text-[var(--b-ink)]">
              {fmtMoney(totalProvision)}
            </span>
            <span className="text-[10.5px] text-[var(--b-muted)]">
              traspasos a provisión
            </span>
          </div>
        </div>

        <div className="mt-3 text-[10.5px] leading-relaxed text-[var(--b-muted2)]">
          Clic en una barra abre los pagos cobrados por préstamo; clic en un
          punto naranja abre las cuotas programadas del periodo.
        </div>

        {/* Floating tooltip matching reference #tip */}
        {tip && (
          <div
            className="pointer-events-none fixed z-50 max-w-[260px] rounded-lg border border-[#3B2F56] bg-[#191526]/95 px-2.5 py-1.5 text-[11.5px] leading-snug text-[#F4EFFA] shadow-[0_10px_24px_-6px_rgba(0,0,0,0.65)]"
            style={{ left: tip.x, top: tip.y }}
          >
            <div className="font-board font-bold text-white">{tip.title}</div>
            {tip.lines.map((line, idx) => (
              <div key={idx} className="text-[#D9B8F0]">
                {line}
              </div>
            ))}
            <div className="text-[10.5px] italic text-[var(--b-muted2)]">
              {tip.hint}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
