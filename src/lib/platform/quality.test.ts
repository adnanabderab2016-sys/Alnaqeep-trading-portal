import { describe, expect, it } from "vitest";
import { buildQualityReport } from "./quality";
import { canProceedWithImport } from "./sandbox";

describe("unified import quality and approval gates", () => {
  it("checks system keys against mapped fields, not source-language headers", () => {
    const sourceRows = [
      { "رقم الصنف": "10101001", "اسم الصنف": "قمح استرالي" },
    ];
    const mappedRows = [
      { sku: "10101001", name: "قمح استرالي" },
    ];

    const report = buildQualityReport({
      rows: sourceRows,
      keyRows: mappedRows,
      valid: mappedRows,
      rejected: 0,
      duplicates: 0,
      key: { cols: ["sku"] },
    });

    expect(report.missingKeyValues).toBe(0);
    expect(report.score).toBe(100);
    expect(report.notes.join(" ")).not.toContain("بدون قيمة مفتاح");
  });

  it("still flags a genuinely missing mapped key", () => {
    const report = buildQualityReport({
      rows: [{ "رقم الصنف": "" }],
      keyRows: [{ sku: "" }],
      valid: [],
      rejected: 1,
      duplicates: 0,
      key: { cols: ["sku"] },
    });

    expect(report.missingKeyValues).toBe(1);
  });

  it("requires explicit approval for a reviewable hold", () => {
    const sandbox = { canApply: false, canApplyWithHumanApproval: true };

    expect(canProceedWithImport(sandbox, false)).toBe(false);
    expect(canProceedWithImport(sandbox, true)).toBe(true);
  });

  it("never allows human approval to override structural or hard blockers", () => {
    const sandbox = { canApply: false, canApplyWithHumanApproval: false };

    expect(canProceedWithImport(sandbox, true)).toBe(false);
  });

  it("allows a clean import without requiring a human override", () => {
    const sandbox = { canApply: true, canApplyWithHumanApproval: false };

    expect(canProceedWithImport(sandbox, false)).toBe(true);
  });
});
