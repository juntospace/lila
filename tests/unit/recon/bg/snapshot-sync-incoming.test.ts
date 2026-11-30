// Unit test for syncSnapshotToDatabase with Banco General snapshot.incoming synchronization.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  reconcileBancoGeneral,
  syncSnapshotToDatabase,
} from "@/supabase/functions/bg-recon/exports.ts";

import { loadBgSamples } from "./fixtures/load-samples";

describe("syncSnapshotToDatabase · BG Incoming synchronization", () => {
  const loaded = loadBgSamples();
  const snapshot = reconcileBancoGeneral(
    loaded.statements,
    loaded.achDetails,
    loaded.yappyReports,
  );

  it("syncs voluntary incoming transactions into recon_transactions", async () => {
    const upsertedRows: Record<string, unknown>[] = [];

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "recon_uploads") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            maybeSingle: vi.fn().mockResolvedValue({
              data: { id: "00000000-0000-0000-0000-000000000001" },
              error: null,
            }),
          };
        }

        if (table === "recon_transactions") {
          return {
            upsert: vi.fn((rows: Record<string, unknown>[]) => {
              upsertedRows.push(...rows);
              return Promise.resolve({ error: null });
            }),
          };
        }

        if (table === "recon_bg_batches" || table === "recon_bg_yappy_batches") {
          return {
            upsert: vi.fn().mockResolvedValue({ error: null }),
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({ error: null }),
            in: vi.fn().mockResolvedValue({ error: null }),
            update: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })),
          };
        }

        return {
          upsert: vi.fn().mockResolvedValue({ error: null }),
          insert: vi.fn().mockResolvedValue({ error: null }),
          delete: vi.fn().mockReturnThis(),
          update: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })),
          eq: vi.fn().mockResolvedValue({ error: null }),
        };
      }),
    };

    const accountId = "00000000-0000-0000-0000-000000000099";
    const result = await syncSnapshotToDatabase(
      mockSupabase as unknown as SupabaseClient,
      accountId,
      snapshot,
    );

    expect(result.incomingUpserted).toBe(snapshot.incoming.length);
    expect(result.yappyDepositsUpserted).toBe(snapshot.yappyBatches.length);
    expect(result.achBatchesUpserted).toBeDefined();
    expect(upsertedRows.length).toBe(
      snapshot.incoming.length + snapshot.yappyBatches.length + result.achBatchesUpserted,
    );

    // Verify properties of upserted recon_transactions
    const receivedRows = upsertedRows.filter((r) => r.state === "confirmed");
    expect(receivedRows.length).toBeGreaterThan(0);

    const incomingRows = upsertedRows.filter(
      (r) =>
        !String(r.row_hash).includes("|bg_yappy_dep|") &&
        !String(r.row_hash).includes("|bg_ach_batch|"),
    );
    for (const r of incomingRows) {
      expect(r.account_id).toBe(accountId);
      expect(typeof r.posted_at).toBe("string");
      expect(["loan_inflow", "non_loan"]).toContain(r.kind);
      expect(["confirmed", "pending", "non_loan"]).toContain(r.state);
      expect(typeof r.row_hash).toBe("string");
      expect((r.row_hash as string).startsWith(`${accountId}|bg_incoming|`)).toBe(true);
    }

    const yappyRows = upsertedRows.filter((r) => String(r.row_hash).includes("|bg_yappy_dep|"));
    expect(yappyRows.length).toBe(snapshot.yappyBatches.length);
    for (const r of yappyRows) {
      expect(r.account_id).toBe(accountId);
      expect(typeof r.posted_at).toBe("string");
      expect(r.kind).toBe("loan_inflow");
      expect(r.state).toBe("confirmed");
      expect(r.code).toBe("DEPOSITO_YAPPY");
      expect(typeof r.row_hash).toBe("string");
      expect((r.row_hash as string).startsWith(`${accountId}|bg_yappy_dep|`)).toBe(true);
    }

    const achBatchRows = upsertedRows.filter((r) => String(r.row_hash).includes("|bg_ach_batch|"));
    expect(achBatchRows.length).toBe(result.achBatchesUpserted);
    for (const r of achBatchRows) {
      expect(r.account_id).toBe(accountId);
      expect(typeof r.posted_at).toBe("string");
      expect(r.kind).toBe("loan_inflow");
      expect(["confirmed", "pending"]).toContain(r.state);
      expect(r.code).toBe("COBRO_ACH");
      expect(typeof r.row_hash).toBe("string");
      expect((r.row_hash as string).startsWith(`${accountId}|bg_ach_batch|`)).toBe(true);
    }

    // Verify specific August 20 transactions
    const aug20Jonathan = upsertedRows.find(
      (r) =>
        r.posted_at === "2026-08-20" &&
        typeof r.description === "string" &&
        r.description.includes("JONATHAN ALFREDO APONTE"),
    );
    expect(aug20Jonathan).toBeDefined();
    expect(aug20Jonathan?.payer_name_raw).toContain("JONATHAN ALFREDO APONTE");
    expect(aug20Jonathan?.state).toBe("confirmed");
    expect(aug20Jonathan?.kind).toBe("loan_inflow");
    expect(aug20Jonathan?.code).toBe("TRANSF_ONLINE");
  });

  it("confirms direct deposits and preserves manual payer/loan assignment", async () => {
    const sampleDeposit = snapshot.incoming.find((i) => i.channel === "Deposit");
    expect(sampleDeposit).toBeDefined();

    const manualAssignments = new Map();
    // Assign using the deposit's canonical UID
    manualAssignments.set(sampleDeposit!.uid, {
      category: "loan",
      notes: "Boleta validada",
      payerName: "CARLOS PEREZ",
      loanRef: "CAPAPR00099999",
    });

    const snapshotWithAsg = reconcileBancoGeneral(
      loaded.statements,
      loaded.achDetails,
      loaded.yappyReports,
      { manualAssignments },
    );

    const upsertedRows: Record<string, unknown>[] = [];
    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "recon_uploads") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            maybeSingle: vi.fn().mockResolvedValue({
              data: { id: "00000000-0000-0000-0000-000000000001" },
              error: null,
            }),
          };
        }
        if (table === "recon_transactions") {
          return {
            upsert: vi.fn((rows: Record<string, unknown>[]) => {
              upsertedRows.push(...rows);
              return Promise.resolve({ error: null });
            }),
          };
        }
        return {
          upsert: vi.fn().mockResolvedValue({ error: null }),
          insert: vi.fn().mockResolvedValue({ error: null }),
          delete: vi.fn().mockReturnThis(),
          update: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })),
          eq: vi.fn().mockResolvedValue({ error: null }),
        };
      }),
    };

    await syncSnapshotToDatabase(
      mockSupabase as unknown as SupabaseClient,
      "00000000-0000-0000-0000-000000000099",
      snapshotWithAsg,
    );

    // All deposits should be confirmed
    const deposits = upsertedRows.filter((r) => r.code === "DEPOSITO");
    expect(deposits.length).toBeGreaterThan(0);
    for (const d of deposits) {
      expect(d.state).toBe("confirmed");
    }

    // The manually assigned deposit should have payer and loan ref populated
    const assignedDeposit = deposits.find(
      (d) => String(d.row_hash).endsWith(`|${sampleDeposit!.uid}`),
    );
    expect(assignedDeposit).toBeDefined();
    expect(assignedDeposit?.payer_name_raw).toBe("CARLOS PEREZ");
    expect(assignedDeposit?.rail_native_ref).toBe("CAPAPR00099999");
  });
});
