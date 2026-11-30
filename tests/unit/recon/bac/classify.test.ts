import { describe, expect, it } from "vitest";

import {
  ACH_PENDING_HOURS,
  classifyBACRow,
  computeFileSha256,
  computeRowHash,
  computeRowHashesWithOccurrence,
  extractPRPayerName,
  normalizeHashDescription,
  normalizeName,
} from "@/supabase/functions/bac-recon/classify.ts";

describe("classifyBACRow", () => {
  it("PR rows are pending with confirmable_after = posted_at + 24h", () => {
    const c = classifyBACRow({ code: "PR", postedAt: "2026-04-05" });
    expect(c.kind).toBe("loan_inflow");
    expect(c.state).toBe("pending");
    expect(c.confirmableAfter).toBe(
      new Date(Date.parse("2026-04-05T00:00:00Z") + ACH_PENDING_HOURS * 3600_000).toISOString(),
    );
  });

  it("4C rows are confirmed immediately", () => {
    expect(classifyBACRow({ code: "4C", postedAt: "2026-04-05" })).toEqual({
      kind: "loan_inflow",
      state: "confirmed",
      confirmableAfter: null,
    });
  });

  it("4E rows (ACH Xpress) are confirmed immediately, same as 4C", () => {
    expect(classifyBACRow({ code: "4E", postedAt: "2026-04-20" })).toEqual({
      kind: "loan_inflow",
      state: "confirmed",
      confirmableAfter: null,
    });
  });

  it("DA rows start as pending_pair until ingest pairs them", () => {
    expect(classifyBACRow({ code: "DA", postedAt: "2026-04-06" })).toEqual({
      kind: "reversal",
      state: "pending_pair",
      confirmableAfter: null,
    });
  });

  it.each(["AD", "TX", "FE", "4A"] as const)("%s is non_loan", (code) => {
    expect(classifyBACRow({ code, postedAt: "2026-04-05" })).toEqual({
      kind: "non_loan",
      state: "non_loan",
      confirmableAfter: null,
    });
  });

  it("unknown codes default to pending without a clock", () => {
    expect(classifyBACRow({ code: "ZZ", postedAt: "2026-04-05" })).toEqual({
      kind: "unknown",
      state: "pending",
      confirmableAfter: null,
    });
  });
});

describe("computeRowHash & computeRowHashesWithOccurrence", () => {
  it("is deterministic, field-sensitive, and occurrence-sensitive", async () => {
    const base = {
      accountId: "acc-1",
      postedAt: "2026-04-05",
      reference: "REF001",
      code: "PR",
      description: "Tef DCD de Jorge",
      debitMinor: 0n,
      creditMinor: 5050n,
      occurrenceIndex: 1,
    };
    const h1 = await computeRowHash(base);
    const h2 = await computeRowHash(base);
    expect(h1).toBe(h2);

    const differentAmount = await computeRowHash({ ...base, creditMinor: 5051n });
    expect(differentAmount).not.toBe(h1);

    const secondOccurrence = await computeRowHash({ ...base, occurrenceIndex: 2 });
    expect(secondOccurrence).not.toBe(h1);
  });

  it("differs by accountId so two accounts can't collide on identical rows", async () => {
    const base = {
      accountId: "acc-1",
      postedAt: "2026-04-05",
      reference: "",
      code: "4C",
      description: "ACH CRE Maria",
      debitMinor: 0n,
      creditMinor: 20000n,
    };
    expect(await computeRowHash(base)).not.toBe(
      await computeRowHash({ ...base, accountId: "acc-2" }),
    );
  });

  it("normalizes whitespace in description so spurious spacing does not duplicate", async () => {
    expect(normalizeHashDescription("  Tef   DCD  de   Jorge  ")).toBe("Tef DCD de Jorge");
    const h1 = await computeRowHash({
      accountId: "acc-1",
      postedAt: "2026-11-24",
      reference: "6480983",
      code: "PR",
      description: "Tef DCD de Jorge Miguel Diaz P",
      debitMinor: 0n,
      creditMinor: 1n,
    });
    const h2 = await computeRowHash({
      accountId: "acc-1",
      postedAt: "2026-11-24",
      reference: " 6480983 ",
      code: "pr",
      description: "  Tef  DCD de  Jorge Miguel Diaz P  ",
      debitMinor: 0n,
      creditMinor: 1n,
    });
    expect(h1).toBe(h2);
  });

  it("deduplicates overlapping reordered intraday statements regardless of balanceMinor while preserving legitimate repeated rows", async () => {
    const accountId = "acc-bac-100412600";
    // Morning export (24 Nov): includes two legitimate $0.01 rows for Jorge Miguel Diaz P
    const file1Rows = [
      { postedAt: "2026-11-24", reference: "6480983", code: "PR", description: "Tef DCD de Tomas Emilio De Sed", debitMinor: 0n, creditMinor: 1n },
      { postedAt: "2026-11-24", reference: "6480983", code: "PR", description: "Tef DCD de Jorge Miguel Diaz P", debitMinor: 0n, creditMinor: 1n },
      { postedAt: "2026-11-24", reference: "6480983", code: "PR", description: "Tef DCD de Jorge Miguel Diaz P", debitMinor: 0n, creditMinor: 1n },
      { postedAt: "2026-11-24", reference: "6480499", code: "PR", description: "Tef DCD de Karen Estefanie Alt", debitMinor: 0n, creditMinor: 1500n },
    ];

    // Overlapping export (24-25 Nov): rows reordered + new rows interleaved (which shifts balanceMinor in real BAC files)
    const file2Rows = [
      { postedAt: "2026-11-24", reference: "6480499", code: "PR", description: "Tef DCD de Karen Estefanie Alt", debitMinor: 0n, creditMinor: 1500n },
      { postedAt: "2026-11-24", reference: "6480983", code: "PR", description: "Tef DCD de Jorge Miguel Diaz P", debitMinor: 0n, creditMinor: 1n },
      { postedAt: "2026-11-24", reference: "6480184", code: "PR", description: "Tef DCD de Karen Estefanie Alt", debitMinor: 0n, creditMinor: 2500n }, // NEW
      { postedAt: "2026-11-24", reference: "6480983", code: "PR", description: "Tef DCD de Tomas Emilio De Sed", debitMinor: 0n, creditMinor: 1n },
      { postedAt: "2026-11-24", reference: "6480983", code: "PR", description: "Tef DCD de Jorge Miguel Diaz P", debitMinor: 0n, creditMinor: 1n },
      { postedAt: "2026-11-25", reference: "6481100", code: "PR", description: "Tef DCD de New Payer", debitMinor: 0n, creditMinor: 500n }, // NEW
    ];

    const hashes1 = await computeRowHashesWithOccurrence(accountId, file1Rows);
    const hashes2 = await computeRowHashesWithOccurrence(accountId, file2Rows);

    // Within file 1, the two identical Jorge rows MUST have distinct hashes (occ #1 and #2)
    expect(new Set(hashes1).size).toBe(4);
    expect(hashes1[1]).not.toBe(hashes1[2]);

    // Every hash from file 1 must appear in file 2 (zero false new rows)
    const set1 = new Set(hashes1);
    const set2 = new Set(hashes2);
    for (const h of set1) {
      expect(set2.has(h)).toBe(true);
    }
    // Exactly 2 genuinely new rows in file 2
    const netNew = hashes2.filter((h) => !set1.has(h));
    expect(netNew).toHaveLength(2);
  });
});

describe("computeFileSha256", () => {
  it("matches the well-known SHA256 of an empty buffer", async () => {
    expect(await computeFileSha256(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});

describe("normalizeName / extractPRPayerName", () => {
  it("strips accents, punctuation, and case", () => {
    expect(normalizeName("Jörgé Miguel Díaz P.")).toBe("JORGE MIGUEL DIAZ P");
  });

  it("extracts payer name after 'DCD de'", () => {
    expect(extractPRPayerName("Tef DCD de Jorge Miguel Diaz P")).toBe("Jorge Miguel Diaz P");
  });

  it("extracts payer name after 'ACH CRE'", () => {
    expect(extractPRPayerName("ACH CRE Maria Lopez")).toBe("Maria Lopez");
  });
});
