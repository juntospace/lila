import React from "react";
import { AlertTriangle } from "lucide-react";

interface WarningsBannerProps {
  warnings: string[];
}

export function PortfolioWarningsBanner({ warnings }: WarningsBannerProps) {
  if (!warnings || warnings.length === 0) return null;

  return (
    <div
      role="status"
      className="rounded-[12px] border border-[#E8A849]/30 bg-[#231A0E] px-4 py-3 text-xs text-[#F5D6A3] shadow-xs"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-[#E8A849]"
          aria-hidden="true"
        />
        <div className="space-y-1">
          <div className="font-semibold text-[#FCE5BC]">
            Avisos de higiene y calidad de datos del lote
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-[#EED09D]">
            {warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
