import { describe, expect, it } from "vitest";
import { claimAdminOrderNotification, readAdminOrderInsert } from "./admin-order-events";

describe("admin order notifications", () => {
  it("accepts only a real public.orders INSERT with an order id", () => {
    expect(readAdminOrderInsert({
      schema: "public",
      table: "orders",
      eventType: "INSERT",
      new: { id: "order-101", order_code: "ORD-101", order_number: 101 },
    })).toEqual({ id: "order-101", code: "ORD-101", number: "101" });
  });

  it("ignores polling and online-reconnect callbacks", () => {
    expect(readAdminOrderInsert({ source: "polling", channel: "admin-live" })).toBeNull();
    expect(readAdminOrderInsert(undefined)).toBeNull();
    expect(readAdminOrderInsert(null)).toBeNull();
  });

  it("ignores notification-table events and order updates", () => {
    expect(readAdminOrderInsert({
      schema: "public", table: "notifications", eventType: "INSERT",
      new: { id: "notification-1" },
    })).toBeNull();
    expect(readAdminOrderInsert({
      schema: "public", table: "orders", eventType: "UPDATE",
      new: { id: "order-102" },
    })).toBeNull();
  });

  it("claims the same order notification only once within the dedupe window", () => {
    const id = "dedupe-order-103";
    const now = 2_000_000_000_000;
    expect(claimAdminOrderNotification(id, now)).toBe(true);
    expect(claimAdminOrderNotification(id, now + 1_000)).toBe(false);
  });

  it("allows a new notification after the dedupe window expires", () => {
    const id = "dedupe-order-104";
    const now = 2_000_000_100_000;
    expect(claimAdminOrderNotification(id, now)).toBe(true);
    expect(claimAdminOrderNotification(id, now + 5 * 60 * 1000)).toBe(true);
  });

  it("rejects empty ids", () => {
    expect(claimAdminOrderNotification("  ")).toBe(false);
  });
});
