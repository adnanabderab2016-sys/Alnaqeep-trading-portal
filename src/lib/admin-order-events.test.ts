import { afterEach, describe, expect, it } from "vitest";
import { claimAdminOrderNotification, readAdminOrderInsert } from "./admin-order-events";

afterEach(() => {
  // The test uses unique IDs; storage is not required in the Node test environment.
});

describe("admin order notifications", () => {
  it("accepts only a real public.orders INSERT with an order id", () => {
    expect(
      readAdminOrderInsert({
        schema: "public",
        table: "orders",
        eventType: "INSERT",
        new: { id: "order-101", order_code: "ORD-101", order_number: 101 },
      }),
    ).toEqual({ id: "order-101", code: "ORD-101", number: "101" });
  });

  it("ignores polling, online reconnect, other tables and non-INSERT events", () => {
    expect(readAdminOrderInsert({ source: "polling", channel: "admin-live" })).toBeNull();
    expect(readAdminOrderInsert(undefined)).toBeNull();
    expect(
      readAdminOrderInsert({
        schema: "public",
        table: "notifications",
        eventType: "INSERT",
        new: { id: "notice-1" },
      }),
    ).toBeNull();
    expect(
      readAdminOrderInsert({
        schema: "public",
        table: "orders",
        eventType: "UPDATE",
        new: { id: "order-102" },
      }),
    ).toBeNull();
  });

  it("claims a given order ID once inside the dedupe interval", () => {
    const id = "layout-order-103";
    const now = 2_000_000_000_000;
    expect(claimAdminOrderNotification(id, now)).toBe(true);
    expect(claimAdminOrderNotification(id, now + 1_000)).toBe(false);
  });

  it("allows a fresh alert after the dedupe interval", () => {
    const id = "layout-order-104";
    const now = 2_000_000_100_000;
    expect(claimAdminOrderNotification(id, now)).toBe(true);
    expect(claimAdminOrderNotification(id, now + 5 * 60 * 1000)).toBe(true);
  });

  it("rejects empty order IDs", () => {
    expect(claimAdminOrderNotification("  ")).toBe(false);
  });
});
