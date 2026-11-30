"use client";

import React from "react";

import type { BoardDataset } from "@/lib/portfolio/board";
import { LOAN_COLS } from "@/lib/portfolio/board-compute";

import { SectionHeader } from "./SectionHeader";

interface MigrationProps {
  data: BoardDataset;
  matrix: {
    dA: string;
    dB: string;
    /** Transposed: rows[endIdx][startIdx] */
    rows: string[][][];
  } | null;
  getLoanRow: (id: string) => (string | number)[];
  onTriggerModal: (
    title: string,
    subtitle: string,
    cols: string[],
    rows: (string | number)[][],
    fname: string,
  ) => void;
}

export function Migration({
  data: D,
  matrix,
  getLoanRow,
  onTriggerModal,
}: MigrationProps) {
  return (
    <section className="pt-2">
      <SectionHeader
        index="03"
        title="Migración entre tramos"
        description="Columnas = tramo al inicio, filas = al final. Verde mejoró, rojo empeoró. Clic en una celda abre la lista."
      />

      <div className="board-card overflow-x-auto p-5">
        {matrix ? (
          <div>
            <div className="mb-3 text-[11.5px] text-[var(--b-muted)]">
              Inicio: <strong className="text-[var(--b-ink)]">{matrix.dA}</strong>{" "}
              → Fin: <strong className="text-[var(--b-ink)]">{matrix.dB}</strong>{" "}
              (instantáneas más cercanas al periodo elegido)
            </div>

            <table className="w-full border-separate border-spacing-[3px] text-[11px]">
              <thead>
                <tr>
                  <th className="p-1 text-right text-[9.5px] font-semibold text-[var(--b-muted)]">
                    fin \ inicio
                  </th>
                  {D.buckets.map((startBucket) => (
                    <th
                      key={startBucket}
                      className="p-1 text-center text-[9.5px] font-semibold text-[var(--b-muted2)]"
                    >
                      {startBucket}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {D.buckets.map((endName, endIdx) => (
                  <tr key={endName}>
                    <td className="pr-2 text-right text-[10.5px] font-semibold whitespace-nowrap text-[var(--b-muted)]">
                      {endName}
                    </td>
                    {D.buckets.map((startName, startIdx) => {
                      const ids = matrix.rows[endIdx][startIdx];
                      const count = ids.length;
                      const isDiag = endIdx === startIdx;
                      const isImproved = endIdx < startIdx;
                      const isWorse = endIdx > startIdx;

                      let cellClass = "bg-[#181423] text-[#453B5C]";
                      let directionLabel = "Sin cambio";
                      if (count > 0) {
                        if (isDiag) {
                          cellClass =
                            "bg-[#251E39] text-[#DED5EE] hover:brightness-115";
                          directionLabel = "Se mantuvo";
                        } else if (isImproved) {
                          cellClass =
                            "bg-[var(--b-good-bg)] text-[var(--b-good-text)] ring-1 ring-inset ring-[#2BD480]/25 hover:brightness-115";
                          directionLabel = "Mejoró";
                        } else if (isWorse) {
                          cellClass =
                            "bg-[var(--b-bad-bg)] text-[var(--b-bad-text)] ring-1 ring-inset ring-[#E56B6B]/25 hover:brightness-115";
                          directionLabel = "Empeoró";
                        }
                      }

                      return (
                        <td
                          key={startName}
                          className={`rounded-[5px] p-0 text-center font-board font-semibold transition-[filter] ${cellClass}`}
                        >
                          {count > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                onTriggerModal(
                                  `Migración: ${startName} → ${endName}`,
                                  `${matrix.dA} → ${matrix.dB} · ${count} préstamos`,
                                  LOAN_COLS,
                                  ids.map(getLoanRow),
                                  `migracion_${startName}_a_${endName}`,
                                )
                              }
                              title={`${startName} → ${endName}: ${count} préstamos (${directionLabel})`}
                              className="block w-full cursor-pointer rounded-[5px] px-1 py-[7px] focus-visible:outline-2 focus-visible:outline-white"
                            >
                              {count}
                            </button>
                          ) : (
                            <span className="block px-1 py-[7px]" aria-hidden="true">
                              ·
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-[10px] border border-dashed border-[var(--b-line)] bg-[var(--b-surface-raised)]/60 px-4 py-4 text-center text-[11.5px] text-[var(--b-muted)]">
            <strong className="text-[var(--b-ink)]">
              Se activa con ≥ 2 días de historial.
            </strong>{" "}
            Carga otro corte diario en la base de datos para visualizar la matriz
            poblada.
          </div>
        )}
      </div>
    </section>
  );
}
