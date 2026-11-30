import React from "react";

interface SectionHeaderProps {
  index: string;
  title: string;
  description?: string;
  rightSlot?: React.ReactNode;
}

export function SectionHeader({
  index,
  title,
  description,
  rightSlot,
}: SectionHeaderProps) {
  return (
    <div className="mb-3.5 flex flex-wrap items-baseline gap-3">
      <div className="flex items-center gap-2.5">
        <span className="rounded-full border border-[var(--b-lila-pill-border)] bg-[var(--b-lila-pill-bg)] px-2.5 py-[2px] font-board text-[11px] font-semibold text-[var(--b-lila-text)]">
          {index}
        </span>
        <h2 className="font-board text-[18.5px] font-semibold tracking-[-0.01em] text-[var(--b-ink)]">
          {title}
        </h2>
      </div>
      {rightSlot ? (
        <div className="ml-auto flex items-center gap-2">{rightSlot}</div>
      ) : (
        description && (
          <p className="ml-auto hidden max-w-[420px] text-right text-[12px] text-[var(--b-muted)] md:block">
            {description}
          </p>
        )
      )}
    </div>
  );
}
