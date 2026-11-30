import React from "react";

import "../board.css";

export function BoardReportSkeleton({
  entityCode: _entityCode = "crediclaro",
}: {
  entityCode?: string;
}) {
  void _entityCode;

  return (
    <div className="board-theme mx-auto max-w-[1120px] space-y-6 animate-pulse">
      {/* Controls filter bar skeleton */}
      <div className="board-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="h-7 w-24 rounded-full bg-[var(--b-surface-raised)]" />
            <div className="h-7 w-28 rounded-full bg-[var(--b-surface-raised)]" />
            <div className="h-7 w-28 rounded-full bg-[var(--b-surface-raised)]" />
          </div>
          <div className="h-8 w-56 rounded-lg bg-[var(--b-surface-raised)]" />
        </div>
      </div>

      {/* KPI Cards skeleton (5 columns) */}
      <section className="space-y-3">
        <div className="flex items-center gap-2.5">
          <span className="rounded-full border border-[var(--b-lila-pill-border)] bg-[var(--b-lila-pill-bg)] px-2.5 py-0.5 font-board text-[11px] font-semibold text-[var(--b-lila-text)]">
            01
          </span>
          <div className="h-5 w-44 rounded bg-[var(--b-surface-raised)]" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="board-card relative overflow-hidden p-4 pl-5"
            >
              <div className="absolute inset-y-0 left-0 w-[3px] bg-[#620494]" />
              <div className="h-3 w-24 rounded bg-[var(--b-surface-raised)]" />
              <div className="mt-3 h-7 w-28 rounded bg-[var(--b-surface-raised)]" />
              <div className="mt-2 h-3 w-32 rounded bg-[var(--b-surface-raised)]" />
            </div>
          ))}
        </div>
      </section>

      {/* Main distribution card skeleton */}
      <section className="space-y-3">
        <div className="flex items-center gap-2.5">
          <span className="rounded-full border border-[var(--b-lila-pill-border)] bg-[var(--b-lila-pill-bg)] px-2.5 py-0.5 font-board text-[11px] font-semibold text-[var(--b-lila-text)]">
            02
          </span>
          <div className="h-5 w-56 rounded bg-[var(--b-surface-raised)]" />
        </div>
        <div className="board-card flex h-64 flex-col justify-between p-5">
          <div className="space-y-3">
            <div className="h-7 w-full rounded bg-[var(--b-surface-raised)]" />
            <div className="h-7 w-full rounded bg-[var(--b-surface-raised)]" />
            <div className="h-7 w-full rounded bg-[var(--b-surface-raised)]" />
          </div>
          <div className="flex gap-8 border-t border-[var(--b-line)] pt-4">
            <div className="h-10 w-36 rounded bg-[var(--b-surface-raised)]" />
            <div className="h-10 w-36 rounded bg-[var(--b-surface-raised)]" />
          </div>
        </div>
      </section>
    </div>
  );
}
