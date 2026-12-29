import { afterEach, describe, expect, it } from "vitest";
import { _resetRecentOrderAlertsForTests, claimNewOrderAlert } from "./admin-alerts";

afterEach(() => _resetRecentOrderAlertsForTests());

describe("new order realtime alert deduplication", () => {
  it("announces the same order ID only once", () => {
    expect(claimNewOrderAlert("order-1", 1_000)).toBe(true);
    expect(claimNewOrderAlert("order-1", 2_000)).toBe(false);
  });

  it("does not suppress a different order", () => {
    expect(claimNewOrderAlert("order-1", 1_000)).toBe(true);
    expect(claimNewOrderAlert("order-2", 1_001)).toBe(true);
  });

  it("allows a new alert after the deduplication window expires", () => {
    expect(claimNewOrderAlert("order-1", 1_000)).toBe(true);
    expect(claimNewOrderAlert("order-1", 1_000 + 60 * 60 * 1000 + 1)).toBe(true);
  });

  it("ignores missing order IDs", () => {
    expect(claimNewOrderAlert("", 1_000)).toBe(false);
    expect(claimNewOrderAlert("   ", 1_000)).toBe(false);
  });
});
