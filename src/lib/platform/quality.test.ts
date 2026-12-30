import { describe, expect, it } from "vitest";
import { buildQualityReport } from "./quality";

describe("unified import quality report", () => {
  it("checks system keys against mapped fields, not source-language headers", () => {
    const sourceRows = [
      { "رقم الصنف": "10101001", "اسم الصنف": "قمح استرالي" },
    ];
    const mappedRows = [{ sku: "10101001", name: "قمح استرالي" }];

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
    expect(report.columns.map((column) => column.column)).toContain("رقم الصنف");
    expect(report.columns.map((column) => column.column)).not.toContain("sku");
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
});
