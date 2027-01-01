import { describe, expect, it } from "vitest";
import { isRowIsolationError } from "@/lib/import-upsert";

describe("import row-error isolation", () => {
  it("fails fast for global SQL parameter-binding errors", () => {
    expect(
      isRowIsolationError({
        code: "42P02",
        message: "there is no parameter $1",
      }),
    ).toBe(false);
  });

  it("fails fast for NOT NULL schema-contract failures instead of splitting every row", () => {
    expect(
      isRowIsolationError({ code: "23502", message: 'null value in column "is_active"' }),
    ).toBe(false);
  });

  it("isolates row-specific foreign-key and check constraints", () => {
    expect(isRowIsolationError({ code: "23503", message: "foreign_key_violation" })).toBe(true);
    expect(isRowIsolationError({ code: "23514", message: "check_violation" })).toBe(true);
  });

  it("fails fast when the error has no PostgreSQL row-constraint code", () => {
    expect(isRowIsolationError(new Error("network timeout"))).toBe(false);
    expect(isRowIsolationError(null)).toBe(false);
  });
});
