import Link from "next/link";
import { Suspense } from "react";
import { UploadCloud } from "lucide-react";

import { OperatorShell } from "@/components/patterns/OperatorShell";
import { requirePermission } from "@/lib/auth/guard";
import { loadBoardDataset } from "@/lib/portfolio/board";
import { getPortfolioClient } from "@/lib/portfolio/client";

import "./board.css";
import { BoardReportView } from "./board-view";
import { BoardReportSkeleton } from "./components/BoardSkeleton";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface BoardPageProps {
  searchParams: Promise<{ entity?: string; date?: string }>;
}

async function BoardReportContent({
  entityCode,
  targetDate,
}: {
  entityCode: string;
  targetDate?: string;
}) {
  const supabase = await getPortfolioClient();
  let dataset = null;
  let loadError: string | null = null;
  try {
    dataset = await loadBoardDataset(supabase, entityCode, targetDate);
  } catch (err) {
    loadError =
      err instanceof Error
        ? `${err.name}: ${err.message}\n${err.stack ?? ""}`
        : String(err);
  }

  const entityLabel =
    entityCode === "crediclaro"
      ? "Crediclaro, S.A."
      : "Junto Soluciones, S.A.";

  if (loadError) {
    return (
      <div className="board-theme mx-auto my-8 max-w-3xl">
        <div className="board-card border-[#E56B6B]/35 p-8 text-left">
          <h3 className="font-board text-base font-semibold text-[#FCA5A5]">
            Error en el servidor al cargar Reporte de Junta
          </h3>
          <p className="mt-1 text-xs text-[var(--b-muted)]">
            Detalle técnico para diagnóstico:
          </p>
          <pre className="mt-4 max-h-96 overflow-auto rounded-lg border border-[var(--b-line)] bg-[var(--b-surface-inset)] p-4 font-mono text-xs text-[#FCA5A5] whitespace-pre-wrap break-all">
            {loadError}
          </pre>
        </div>
      </div>
    );
  }

  return (
    <div className="board-theme mx-auto max-w-[1120px] space-y-5">
      {dataset ? (
        <BoardReportView data={dataset} entityLabel={entityLabel} />
      ) : (
        <div className="board-card mx-auto max-w-xl p-10 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-[var(--b-lila-pill-border)] bg-[var(--b-lila-pill-bg)] text-[var(--b-lila-text)]">
            <UploadCloud className="h-6 w-6" />
          </div>
          <h3 className="font-board text-base font-semibold text-[var(--b-ink)]">
            No hay datos de cartera disponibles
          </h3>
          <p className="mt-1 text-xs text-[var(--b-muted)]">
            Para visualizar las métricas y la distribución de mora para la Junta,
            carga un backup de LoanDisk (CSV) desde el panel de ingesta.
          </p>
          <div className="mt-6 flex justify-center">
            <Link
              href="/portfolio"
              className="rounded-lg bg-[#620494] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#7A14B2]"
            >
              Ir a Ingesta de Cartera
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default async function PortfolioBoardPage({
  searchParams,
}: BoardPageProps) {
  const session = await requirePermission("portfolio:view");
  const params = (await searchParams) ?? {};
  const entityCode = params.entity || "crediclaro";
  const targetDate = params.date;

  return (
    <OperatorShell session={session}>
      <Suspense fallback={<BoardReportSkeleton entityCode={entityCode} />}>
        <BoardReportContent entityCode={entityCode} targetDate={targetDate} />
      </Suspense>
    </OperatorShell>
  );
}
