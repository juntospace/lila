"use client";

import React, { useState } from "react";

import type { DelinqPoint } from "@/lib/portfolio/board-compute";

import { SectionHeader } from "./SectionHeader";

interface DelinquencyProps {
  points: DelinqPoint[];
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

export function Delinquency({ points }: DelinquencyProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const fmtMoney = (x: number) =>
    "$" + Math.round(x || 0).toLocaleString("en-US");

  const width = 880;
  const height = 250;
  const padL = 58;
  const padR = 48;
  const padT = 18;
  const padB = 38;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxDollar = Math.max(1, ...points.map((p) => Math.max(p.d30, p.d90)));
  const n = points.length;

  const xPos = (i: number) =>
    n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW;
  const yDollar = (v: number) => padT + plotH - (v / maxDollar) * plotH;
  // Right axis: fixed 0-100% scale
  const yPct = (pct: number) =>
    padT + plotH - (Math.min(100, Math.max(0, pct)) / 100) * plotH;

  const lineD30 = points
    .map((p, i) => `${xPos(i).toFixed(1)},${yDollar(p.d30).toFixed(1)}`)
    .join(" ");
  const linePct30 = points
    .map((p, i) => `${xPos(i).toFixed(1)},${yPct(p.pct30).toFixed(1)}`)
    .join(" ");
  const linePct90 = points
    .map((p, i) => `${xPos(i).toFixed(1)},${yPct(p.pct90).toFixed(1)}`)
    .join(" ");

  return (
    <section className="pt-2">
      <SectionHeader
        index="05"
        title="Evolución de la morosidad"
        description="Saldo en mora en $ (eje izq.) y % de la cartera (eje der., 0–100) en el tiempo."
      />

      <div className="board-card space-y-3.5 p-5">
        {points.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[var(--b-line)] bg-[var(--b-surface-raised)]/60 px-4 py-4 text-center text-[11.5px] text-[var(--b-muted)]">
            No hay puntos de morosidad en el rango y filtros seleccionados.
          </div>
        ) : (
          <>
            {points.length === 1 && (
              <div className="rounded-[10px] border border-[#E8A849]/30 bg-[#231A0E] px-3.5 py-2 text-xs text-[#F5D6A3]">
                Solo hay 1 instantánea en este periodo ({points[0].date}). Carga
                más cortes históricos para visualizar la tendencia temporal.
              </div>
            )}

            <div className="overflow-x-auto">
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className="block h-auto w-full min-w-[600px] select-none overflow-visible"
              >
                {/* Grid lines + Left ($) & Right (0-100%) axes */}
                {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                  const valDollar = maxDollar * t;
                  const valPct = 100 * t;
                  const y = padT + plotH - t * plotH;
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
                        ${fmtK(valDollar)}
                      </text>
                      <text
                        x={width - padR + 8}
                        y={y + 3}
                        textAnchor="start"
                        fontSize="10"
                        fill="#8F85A3"
                      >
                        {Math.round(valPct)}%
                      </text>
                    </g>
                  );
                })}

                {/* Lines when >= 2 points */}
                {points.length > 1 && (
                  <>
                    <polyline
                      fill="none"
                      stroke="#A855F7"
                      strokeWidth={2.4}
                      points={lineD30}
                    />
                    <polyline
                      fill="none"
                      stroke="#E56B6B"
                      strokeWidth={2.4}
                      strokeDasharray="5 3"
                      points={linePct30}
                    />
                    <polyline
                      fill="none"
                      stroke="#FF9A52"
                      strokeWidth={2}
                      strokeDasharray="2 3"
                      points={linePct90}
                    />
                  </>
                )}

                {/* Data points and X-axis labels */}
                {points.map((p, i) => {
                  const cx = xPos(i);
                  const showLabel =
                    n <= 12 || i % Math.ceil(n / 10) === 0 || i === n - 1;
                  const isHovered = hoveredIdx === i;

                  return (
                    <g key={p.key} className="pointer-events-none">
                      <circle
                        cx={cx}
                        cy={yDollar(p.d30)}
                        r={isHovered ? 5.5 : 3.5}
                        fill="#A855F7"
                        stroke={isHovered ? "#FFFFFF" : "#13111C"}
                        strokeWidth={isHovered ? 2 : 1}
                      />
                      <circle
                        cx={cx}
                        cy={yPct(p.pct30)}
                        r={isHovered ? 5.5 : 3.5}
                        fill="#E56B6B"
                        stroke={isHovered ? "#FFFFFF" : "#13111C"}
                        strokeWidth={isHovered ? 2 : 1}
                      />
                      <circle
                        cx={cx}
                        cy={yPct(p.pct90)}
                        r={isHovered ? 5 : 3}
                        fill="#FF9A52"
                        stroke={isHovered ? "#FFFFFF" : "#13111C"}
                        strokeWidth={isHovered ? 1.5 : 1}
                      />

                      {showLabel && (
                        <text
                          x={cx}
                          y={height - 12}
                          textAnchor="middle"
                          fontSize="9.5"
                          fill="#8F85A3"
                        >
                          {shortLab(p.key)}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Invisible hover columns across the plot area */}
                {points.map((p, i) => {
                  const cx = xPos(i);
                  const colW = n <= 1 ? plotW : plotW / (n - 1);
                  const xStart = n <= 1 ? padL : Math.max(padL, cx - colW / 2);
                  const xEnd =
                    n <= 1
                      ? padL + plotW
                      : Math.min(width - padR, cx + colW / 2);
                  const actualW = Math.max(16, xEnd - xStart);

                  return (
                    <rect
                      key={`hover-col-${p.key}`}
                      x={cx - actualW / 2}
                      y={padT}
                      width={actualW}
                      height={plotH}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredIdx(i)}
                      onMouseLeave={() => setHoveredIdx(null)}
                    />
                  );
                })}

                {/* Interactive Tooltip Card */}
                {hoveredIdx !== null &&
                  points[hoveredIdx] &&
                  (() => {
                    const p = points[hoveredIdx];
                    const cx = xPos(hoveredIdx);
                    const tooltipW = 158;
                    const tooltipH = 74;
                    const tooltipX =
                      cx + 12 + tooltipW > width - padR
                        ? cx - tooltipW - 12
                        : cx + 12;
                    const tooltipY = Math.max(
                      padT + 4,
                      Math.min(yPct(p.pct30) - 12, height - padB - tooltipH),
                    );

                    return (
                      <g className="pointer-events-none">
                        <line
                          x1={cx}
                          y1={padT}
                          x2={cx}
                          y2={padT + plotH}
                          stroke="#5B4D78"
                          strokeDasharray="3 3"
                          strokeWidth={1}
                        />

                        <rect
                          x={tooltipX}
                          y={tooltipY}
                          width={tooltipW}
                          height={tooltipH}
                          rx={8}
                          fill="#191526"
                          stroke="#3B2F56"
                          strokeWidth={1}
                        />
                        <text
                          x={tooltipX + 10}
                          y={tooltipY + 17}
                          fill="#FFFFFF"
                          fontSize="11"
                          fontWeight="700"
                        >
                          {p.date}
                        </text>
                        <text
                          x={tooltipX + 10}
                          y={tooltipY + 34}
                          fill="#D4CBE3"
                          fontSize="10.5"
                        >
                          Mora 30+:{" "}
                          <tspan fontWeight="700" fill="#D9B8F0">
                            {fmtMoney(p.d30)}
                          </tspan>
                        </text>
                        <text
                          x={tooltipX + 10}
                          y={tooltipY + 49}
                          fill="#D4CBE3"
                          fontSize="10.5"
                        >
                          CeR 30+:{" "}
                          <tspan fontWeight="700" fill="#FCA5A5">
                            {p.pct30.toFixed(1)}%
                          </tspan>
                        </text>
                        <text
                          x={tooltipX + 10}
                          y={tooltipY + 64}
                          fill="#D4CBE3"
                          fontSize="10.5"
                        >
                          CeR 90+:{" "}
                          <tspan fontWeight="700" fill="#FFBD8A">
                            {p.pct90.toFixed(1)}%
                          </tspan>
                        </text>
                      </g>
                    );
                  })()}
              </svg>
            </div>
          </>
        )}

        {/* Legend (.legend) */}
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--b-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <i
              className="inline-block h-[10px] w-[10px] rounded-[3px] bg-[#A855F7]"
              aria-hidden="true"
            />
            Saldo en mora 30+ ($, izq.)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i
              className="inline-block w-4 border-t-2 border-dashed border-[#E56B6B]"
              aria-hidden="true"
            />
            CeR 30+ (% der., 0–100)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i
              className="inline-block w-4 border-t-2 border-dotted border-[#FF9A52]"
              aria-hidden="true"
            />
            CeR 90+ (% der., 0–100)
          </span>
        </div>
      </div>
    </section>
  );
}
