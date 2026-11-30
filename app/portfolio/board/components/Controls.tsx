"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

import type { BoardDataset } from "@/lib/portfolio/board";
import {
  type BaseSaldo,
  fbtnLabel,
  type PeriodPreset,
} from "@/lib/portfolio/board-compute";

/** High-contrast dark-surface segment swatches faithful to Junto's reference hues */
export const BOARD_SEG_COLORS = ["#A855F7", "#6C5CE7", "#FF9A52"];

const SEG_SHORT: Record<string, string> = {
  Adelantos: "Adelantos",
  "Personal con Garantía": "P. con Garantía",
  "Personal sin Garantía": "P. sin Garantía",
};

interface ControlsProps {
  data: BoardDataset;
  selectedSegs: Set<string>;
  onChangeSegs: (next: Set<string>) => void;
  baseSaldo: BaseSaldo;
  onChangeBaseSaldo: (base: BaseSaldo) => void;
  period: PeriodPreset;
  onChangePeriod: (p: PeriodPreset) => void;
  rangeStart: string;
  rangeEnd: string;
  onChangeRangeStart: (v: string) => void;
  onChangeRangeEnd: (v: string) => void;
  granNote?: string;
  filterTg: Set<string>;
  onChangeTg: (next: Set<string>) => void;
  filterTc: Set<string>;
  onChangeTc: (next: Set<string>) => void;
  filterGc: Set<string>;
  onChangeGc: (next: Set<string>) => void;
  filterMr: Set<string>;
  onChangeMr: (next: Set<string>) => void;
}

interface FilterDropdownProps {
  label: string;
  options: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}

function FilterDropdown({
  label,
  options,
  selected,
  onChange,
}: FilterDropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    if (open) {
      document.addEventListener("mousedown", handleOutside);
      document.addEventListener("keydown", handleEsc);
    }
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  const allChecked = selected.size >= options.length;
  const btnText = fbtnLabel(selected, options);

  const toggleAll = () => {
    if (allChecked) {
      onChange(new Set(options.length > 0 ? [options[0]] : []));
    } else {
      onChange(new Set(options));
    }
  };

  const toggleOption = (val: string) => {
    const next = new Set(selected);
    if (next.has(val)) {
      if (next.size > 1) {
        next.delete(val);
        onChange(next);
      }
    } else {
      next.add(val);
      onChange(next);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1.5 rounded-[9px] border px-2.5 py-[5px] text-[11.5px] font-medium whitespace-nowrap transition ${
          !allChecked
            ? "border-[#B77CE6]/60 bg-[#620494]/25 text-[#F4EFFA] shadow-[0_2px_10px_-4px_rgba(168,85,247,0.45)]"
            : "border-[var(--b-line)] bg-[var(--b-surface-raised)] text-[var(--b-ink)] hover:border-[#43355E]"
        }`}
      >
        <span className="text-[var(--b-muted)]">{label}:</span>
        <strong className="max-w-[130px] truncate font-bold text-[#D9B8F0]">
          {btnText}
        </strong>
        <ChevronDown
          className={`h-3 w-3 text-[var(--b-muted2)] transition-transform ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="absolute left-0 z-40 mt-1.5 min-w-[210px] rounded-[12px] border border-[#352A4B] bg-[#161322] p-2.5 shadow-[0_18px_44px_-10px_rgba(0,0,0,0.7)]">
          <div className="mb-1.5 flex items-center justify-between border-b border-[var(--b-line-subtle)] pb-1.5">
            <label className="board-checkbox-label flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-[#D9B8F0] hover:bg-[#620494]/20">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={toggleAll}
                className="board-checkbox h-3.5 w-3.5 rounded"
              />
              <span>Todas</span>
            </label>
            <span className="text-[10px] text-[var(--b-muted2)]">
              {selected.size}/{options.length}
            </span>
          </div>

          <div className="max-h-56 space-y-0.5 overflow-y-auto">
            {options.map((opt) => {
              const isChecked = selected.has(opt);
              return (
                <label
                  key={opt}
                  className="board-checkbox-label flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-[12px] text-[var(--b-ink)] transition hover:bg-[#620494]/20"
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleOption(opt)}
                    className="board-checkbox h-3.5 w-3.5 rounded"
                  />
                  <span className="truncate">{opt}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function Controls({
  data: D,
  selectedSegs,
  onChangeSegs,
  baseSaldo,
  onChangeBaseSaldo,
  period,
  onChangePeriod,
  rangeStart,
  rangeEnd,
  onChangeRangeStart,
  onChangeRangeEnd,
  granNote,
  filterTg,
  onChangeTg,
  filterTc,
  onChangeTc,
  filterGc,
  onChangeGc,
  filterMr,
  onChangeMr,
}: ControlsProps) {
  return (
    <div className="sticky top-0 z-30 rounded-[14px] border border-[var(--b-line)] bg-[#13111C]/92 px-4 py-3 shadow-[var(--b-shadow)] backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
        {/* Segment Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold tracking-[0.1em] text-[var(--b-muted2)] uppercase">
            Segmento
          </span>
          <div className="flex flex-wrap gap-1.5">
            {D.segments.map((seg, idx) => {
              const active = selectedSegs.has(seg);
              const swatch = BOARD_SEG_COLORS[idx] ?? "#A855F7";
              return (
                <button
                  key={seg}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const next = new Set(selectedSegs);
                    if (active && next.size > 1) {
                      next.delete(seg);
                    } else {
                      next.add(seg);
                    }
                    onChangeSegs(next);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-[5px] text-[11.5px] font-medium whitespace-nowrap transition ${
                    active
                      ? "border-[#B06CE3]/55 bg-[#620494]/25 text-[#F4EFFA] opacity-100 shadow-[0_2px_10px_-4px_rgba(168,85,247,0.5)]"
                      : "border-[var(--b-line)] bg-[var(--b-surface-inset)] text-[var(--b-muted)] opacity-55 hover:opacity-85"
                  }`}
                >
                  <span
                    className="h-[9px] w-[9px] shrink-0 rounded-[3px]"
                    style={{ backgroundColor: swatch }}
                    aria-hidden="true"
                  />
                  {SEG_SHORT[seg] ?? seg}
                </button>
              );
            })}
          </div>
        </div>

        {/* Base del Saldo Switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold tracking-[0.1em] text-[var(--b-muted2)] uppercase">
            Base del saldo
          </span>
          <div className="inline-flex gap-0.5 rounded-[9px] border border-[var(--b-line)] bg-[var(--b-surface-inset)] p-[3px]">
            {(
              [
                { id: "total", label: "Saldo total" },
                { id: "capital", label: "Capital" },
                { id: "capital_int", label: "Capital + int." },
              ] as const
            ).map((b) => {
              const active = baseSaldo === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeBaseSaldo(b.id)}
                  className={`rounded-[6px] px-2.5 py-[5px] text-[11.5px] whitespace-nowrap transition ${
                    active
                      ? "bg-[#620494] font-semibold text-white shadow-xs"
                      : "font-medium text-[var(--b-muted)] hover:text-[var(--b-ink)]"
                  }`}
                >
                  {b.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Period Switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold tracking-[0.1em] text-[var(--b-muted2)] uppercase">
            Periodo
          </span>
          <div className="inline-flex gap-0.5 rounded-[9px] border border-[var(--b-line)] bg-[var(--b-surface-inset)] p-[3px]">
            {(
              [
                { id: "todo", label: "Todo" },
                { id: "anio", label: "Año" },
                { id: "mes", label: "Mes" },
                { id: "semana", label: "Semana" },
                { id: "rango", label: "Rango" },
              ] as const
            ).map((p) => {
              const active = period === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangePeriod(p.id)}
                  className={`rounded-[6px] px-2.5 py-[5px] text-[11.5px] whitespace-nowrap transition ${
                    active
                      ? "bg-[#620494] font-semibold text-white shadow-xs"
                      : "font-medium text-[var(--b-muted)] hover:text-[var(--b-ink)]"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {period === "rango" && (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              <input
                type="date"
                aria-label="Fecha inicial"
                value={rangeStart}
                onChange={(e) => onChangeRangeStart(e.target.value)}
                className="rounded-lg border border-[var(--b-line)] bg-[var(--b-surface-inset)] px-2 py-1 text-[var(--b-ink)] [color-scheme:dark] focus:border-[#B06CE3] focus:outline-none"
              />
              <span className="text-[10px] font-bold tracking-[0.1em] text-[var(--b-muted2)] uppercase">
                a
              </span>
              <input
                type="date"
                aria-label="Fecha final"
                value={rangeEnd}
                onChange={(e) => onChangeRangeEnd(e.target.value)}
                className="rounded-lg border border-[var(--b-line)] bg-[var(--b-surface-inset)] px-2 py-1 text-[var(--b-ink)] [color-scheme:dark] focus:border-[#B06CE3] focus:outline-none"
              />
              {granNote && (
                <span className="text-[10.5px] text-[var(--b-muted2)]">
                  {granNote}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Dimension Filters Row */}
      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--b-line-subtle)] pt-2.5">
        <span className="mr-0.5 text-[10px] font-bold tracking-[0.1em] text-[var(--b-muted2)] uppercase">
          Filtros
        </span>
        <FilterDropdown
          label="Garantía"
          options={D.filtVals.tg}
          selected={filterTg}
          onChange={onChangeTg}
        />
        <FilterDropdown
          label="Cartera"
          options={D.filtVals.tc}
          selected={filterTc}
          onChange={onChangeTc}
        />
        <FilterDropdown
          label="Gestor"
          options={D.filtVals.gc}
          selected={filterGc}
          onChange={onChangeGc}
        />
        <FilterDropdown
          label="Motor"
          options={D.filtVals.mr}
          selected={filterMr}
          onChange={onChangeMr}
        />
      </div>
    </div>
  );
}
