import { describe, expect, it } from "vitest";
import { canProceedWithImport } from "./sandbox";

describe("human approval gate", () => {
  it("allows imports that passed every gate", () => {
    expect(
      canProceedWithImport(
        { canApply: true, canApplyWithHumanApproval: false },
        false,
      ),
    ).toBe(true);
  });

  it("allows explicit approval only for a DQS-only review hold", () => {
    const held = { canApply: false, canApplyWithHumanApproval: true };
    expect(canProceedWithImport(held, false)).toBe(false);
    expect(canProceedWithImport(held, true)).toBe(true);
  });

  it("does not allow human approval to bypass structural blockers", () => {
    expect(
      canProceedWithImport(
        { canApply: false, canApplyWithHumanApproval: false },
        true,
      ),
    ).toBe(false);
  });
});
