import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { consolidateStatements } from "@/supabase/functions/bg-recon/consolidation.ts";
import { reconcileBancoGeneral } from "@/supabase/functions/bg-recon/reconcile.ts";
import { syncSnapshotToDatabase } from "@/supabase/functions/bg-recon/snapshot-sync.ts";
import type {
  BgParsedStatement,
  BgParsedYappyReport,
} from "@/supabase/functions/bg-recon/types.ts";

describe("BG Yappy deduplication & status precedence", () => {
  it("never downgrades a 'Procesado' transaction back to 'En tránsito' regardless of filename order", () => {
    const statement: BgParsedStatement = {
      fileType: "statement",
      filename: "movimientos_nov25.xlsx",
      layoutTitle: "BGPCheckingMovementsExcel",
      accountNumber: "03-43-01-106691-6",
      companyName: "CREDICLARO, S.A.",
      startDate: "2026-11-24",
      endDate: "2026-11-25",
      downloadedAt: new Date("2026-11-25T20:00:00Z"),
      rows: [
        {
          postedDate: "2026-11-25",
          code: "40",
          description: "DEPOSITO YAPPY - @financieracrediclaro (1 TRANSACCIONES)",
          debitMinor: null,
          creditMinor: 2500n,
          balanceMinor: 102500n,
          ref1: "",
          ref2: "",
        },
      ],
      errors: [],
    };

    // Report A has newer confirmed status ("Procesado"), filename sorts FIRST alphabetically, no timestamp
    const newerConfirmedReport: BgParsedYappyReport = {
      fileType: "yappy",
      filename: "a_yappy_24_25_nov.xlsx",
      collectionPoint: "@financieracrediclaro",
      downloadedAt: null,
      uploadedAt: new Date("2026-11-25T18:00:00Z"),
      rows: [
        {
          date: "2026-11-24",
          time: "10:15:00",
          reference: "ASQFN-9990001",
          clientName: "MARIA LOPEZ",
          phoneNumber: "6000-0001",
          comment: "cuota",
          bankStatus: "Procesado",
          amountMinor: 2500n,
          amount: 25,
        },
      ],
      errors: [],
    };

    // Report B has older status ("En tránsito"), filename sorts LATER alphabetically, no timestamp
    const olderInTransitReport: BgParsedYappyReport = {
      fileType: "yappy",
      filename: "z_yappy_24_nov.xlsx",
      collectionPoint: "@financieracrediclaro",
      downloadedAt: null,
      uploadedAt: new Date("2026-11-24T18:00:00Z"),
      rows: [
        {
          date: "2026-11-24",
          time: "10:15:00",
          reference: " asqfn-9990001 ",
          clientName: "MARIA LOPEZ",
          phoneNumber: "6000-0001",
          comment: "cuota",
          bankStatus: "En tránsito",
          amountMinor: 2500n,
          amount: 25,
        },
      ],
      errors: [],
    };

    // Pass reports in BOTH orders (and even without uploadedAt) to prove status precedence holds
    for (const reports of [
      [newerConfirmedReport, olderInTransitReport],
      [olderInTransitReport, newerConfirmedReport],
      [
        { ...newerConfirmedReport, uploadedAt: null },
        { ...olderInTransitReport, uploadedAt: null },
      ],
    ]) {
      const snapshot = reconcileBancoGeneral([statement], [], reports);
      expect(snapshot.yappyPayments).toHaveLength(1);
      expect(snapshot.yappyPayments[0].bankStatus).toBe("Procesado");
      expect(snapshot.yappyPayments[0].status).toBe("received");
      expect(snapshot.yappyBatches).toHaveLength(1);
      expect(snapshot.yappyBatches[0].status).toBe("settled");
    }
  });

  it("soft-deletes stale Yappy lines/batches and ACH batches in syncSnapshotToDatabase before reactivating current snapshot", async () => {
    const deactivatedTables: string[] = [];
    const deletedTables: string[] = [];

    const mockSupabase = {
      from: vi.fn((table: string) => ({
        delete: vi.fn(() => {
          deletedTables.push(table);
          return { eq: vi.fn().mockResolvedValue({ error: null }) };
        }),
        update: vi.fn((payload: Record<string, unknown>) => {
          if (payload.is_active === false) {
            deactivatedTables.push(table);
          }
          return { eq: vi.fn().mockResolvedValue({ error: null }) };
        }),
        upsert: vi.fn().mockResolvedValue({ error: null }),
        insert: vi.fn().mockResolvedValue({ error: null }),
      })),
    };

    const snapshot = reconcileBancoGeneral([], [], []);
    await syncSnapshotToDatabase(
      mockSupabase as unknown as SupabaseClient,
      "acct-bg-test",
      snapshot,
    );

    expect(deactivatedTables).toContain("recon_bg_batches");
    expect(deactivatedTables).toContain("recon_bg_yappy_batches");
    expect(deactivatedTables).toContain("recon_bg_yappy_lines");
    expect(deletedTables).toContain("recon_bg_coverage");
  });
});

describe("BG consolidateStatements · intraday reorder / balance shift handling", () => {
  it("absorbs intraday reordered statements by multiset inclusion without quarantining the day", () => {
    const stMorning: BgParsedStatement = {
      fileType: "statement",
      filename: "bg_24nov_am.xlsx",
      layoutTitle: "BGPCheckingMovementsExcel",
      accountNumber: "03-43-01-106691-6",
      companyName: "CREDICLARO, S.A.",
      startDate: "2026-11-24",
      endDate: "2026-11-24",
      downloadedAt: new Date("2026-11-24T12:00:00Z"),
      rows: [
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE ALICE",
          debitMinor: null,
          creditMinor: 1000n,
          balanceMinor: 101000n,
          ref1: "R1",
          ref2: "",
        },
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE BOB",
          debitMinor: null,
          creditMinor: 2000n,
          balanceMinor: 103000n,
          ref1: "R2",
          ref2: "",
        },
      ],
      errors: [],
    };

    // Afternoon export: BOB and ALICE appear in opposite order + a new transfer CHARLIE is inserted
    // -> every running balanceMinor shifts!
    const stAfternoon: BgParsedStatement = {
      fileType: "statement",
      filename: "bg_24nov_pm.xlsx",
      layoutTitle: "BGPCheckingMovementsExcel",
      accountNumber: "03-43-01-106691-6",
      companyName: "CREDICLARO, S.A.",
      startDate: "2026-11-24",
      endDate: "2026-11-24",
      downloadedAt: new Date("2026-11-24T18:00:00Z"),
      rows: [
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE BOB",
          debitMinor: null,
          creditMinor: 2000n,
          balanceMinor: 102000n,
          ref1: "",
          ref2: "",
        },
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE CHARLIE",
          debitMinor: null,
          creditMinor: 500n,
          balanceMinor: 102500n,
          ref1: "R3",
          ref2: "",
        },
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE ALICE",
          debitMinor: null,
          creditMinor: 1000n,
          balanceMinor: 103500n,
          ref1: "",
          ref2: "",
        },
      ],
      errors: [],
    };

    const alerts: string[] = [];
    const res = consolidateStatements([stMorning, stAfternoon], "03-43-01-106691-6", alerts);

    expect(res.quarantinedDays.size).toBe(0);
    expect(res.movements).toHaveLength(3);
    // Ref1 enrichments preserved by multiset occurrence match despite reordering
    const alice = res.movements.find((m) => m.description.includes("ALICE"));
    const bob = res.movements.find((m) => m.description.includes("BOB"));
    expect(alice?.ref1).toBe("R1");
    expect(bob?.ref1).toBe("R2");
    expect(alerts.some((a) => a.includes("[REORDERED SNAPSHOT]"))).toBe(true);
  });

  it("still quarantines the day when a true conflict exists (row mutated or missing)", () => {
    const st1: BgParsedStatement = {
      fileType: "statement",
      filename: "bg_conflict_1.xlsx",
      layoutTitle: "BGPCheckingMovementsExcel",
      accountNumber: "03-43-01-106691-6",
      companyName: "CREDICLARO, S.A.",
      startDate: "2026-11-24",
      endDate: "2026-11-24",
      downloadedAt: new Date("2026-11-24T12:00:00Z"),
      rows: [
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE ALICE",
          debitMinor: null,
          creditMinor: 1000n,
          balanceMinor: 101000n,
          ref1: "",
          ref2: "",
        },
      ],
      errors: [],
    };

    const st2: BgParsedStatement = {
      ...st1,
      filename: "bg_conflict_2.xlsx",
      rows: [
        {
          postedDate: "2026-11-24",
          code: "2627",
          description: "BANCA EN LINEA TRANSFERENCIA DE ALICE",
          debitMinor: null,
          creditMinor: 9999n, // mutated amount
          balanceMinor: 109999n,
          ref1: "",
          ref2: "",
        },
      ],
    };

    const alerts: string[] = [];
    const res = consolidateStatements([st1, st2], "03-43-01-106691-6", alerts);

    expect(res.quarantinedDays.has("2026-11-24")).toBe(true);
    expect(res.movements).toHaveLength(0);
    expect(alerts.some((a) => a.includes("[SNAPSHOT CONFLICT]"))).toBe(true);
  });
});
