import Link from "next/link";
import { Suspense } from "react";
import { Layers, UploadCloud } from "lucide-react";

import { OperatorShell } from "@/components/patterns/OperatorShell";
import { requirePermission } from "@/lib/auth/guard";
import { loadBoardDataset } from "@/lib/portfolio/board";
import { getPortfolioClient } from "@/lib/portfolio/client";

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

  if (loadError) {
    return (
      <div className="mx-auto my-12 max-w-3xl rounded-2xl border border-rose-500/30 bg-bg-surface p-8 text-left shadow-e2">
        <h3 className="text-base font-semibold text-rose-400">
          Error en el servidor al cargar Reporte de Junta
        </h3>
        <p className="mt-1 text-xs text-fg-muted">
          Detalle técnico para diagnóstico:
        </p>
        <pre className="mt-4 max-h-96 overflow-auto rounded-lg bg-bg-raised p-4 font-mono text-xs text-rose-300 whitespace-pre-wrap break-all">
          {loadError}
        </pre>
      </div>
    );
  }

  return (
    <>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-fg">
              Reporte de Junta Directiva
            </h1>
            {dataset?.policyVersion && (
              <span className="rounded-full bg-[#F1E6F8] px-2.5 py-0.5 text-xs font-semibold text-[#4C0374]">
                Política {dataset.policyVersion}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-fg-muted">
            Cartera y envejecimiento de préstamos ·{" "}
            {entityCode === "crediclaro"
              ? "Crediclaro, S.A."
              : "Junto Soluciones, S.A."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/portfolio/collections"
            className="flex items-center gap-1.5 rounded-lg border border-border-subtle bg-bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-bg-raised"
          >
            <Layers className="h-3.5 w-3.5" />
            Plan de Cobranzas
          </Link>
          <Link
            href="/portfolio"
            className="flex items-center gap-1.5 rounded-lg bg-[#620494] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#4C0374]"
          >
            <UploadCloud className="h-3.5 w-3.5" />
            Cargar Backup
          </Link>
        </div>
      </header>

      {dataset ? (
        <BoardReportView data={dataset} />
      ) : (
        <div className="mx-auto max-w-xl rounded-2xl border border-border-subtle bg-bg-surface p-10 text-center shadow-xs">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#F1E6F8] text-[#620494]">
            <UploadCloud className="h-6 w-6" />
          </div>
          <h3 className="text-base font-semibold text-fg">
            No hay datos de cartera disponibles
          </h3>
          <p className="mt-1 text-xs text-fg-muted">
            Para visualizar las métricas y la distribución de mora para la Junta,
            carga un backup de LoanDisk (CSV) desde el panel de ingesta.
          </p>
          <div className="mt-6 flex justify-center">
            <Link
              href="/portfolio"
              className="rounded-lg bg-[#620494] px-4 py-2 text-xs font-medium text-white hover:bg-[#4C0374]"
            >
              Ir a Ingesta de Cartera
            </Link>
          </div>
        </div>
      )}
    </>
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
