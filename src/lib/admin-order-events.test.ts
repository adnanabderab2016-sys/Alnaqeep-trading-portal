import { describe, expect, it } from "vitest";
import {
  claimAdminOrderNotification,
  readAdminOrderInsert,
} from "./admin-order-events";

describe("admin order notification eligibility", () => {
  it("accepts only a public.orders INSERT with a real order id", () => {
    expect(
      readAdminOrderInsert({
        schema: "public",
        table: "orders",
        eventType: "INSERT",
        new: { id: "order-test-1", order_code: "ORD-1", order_number: 1 },
      }),
    ).toEqual({ id: "order-test-1", code: "ORD-1", number: "1" });
  });

  it("rejects polling, online reconnect, wrong schema/table and non-INSERT events", () => {
    expect(readAdminOrderInsert({ source: "polling", channel: "admin-live" })).toBeNull();
    expect(readAdminOrderInsert(undefined)).toBeNull();
    expect(
      readAdminOrderInsert({
        table: "orders",
        eventType: "INSERT",
        new: { id: "no-schema" },
      }),
    ).toBeNull();
    expect(
      readAdminOrderInsert({
        schema: "private",
        table: "orders",
        eventType: "INSERT",
        new: { id: "wrong-schema" },
      }),
    ).toBeNull();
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
        new: { id: "updated-1" },
      }),
    ).toBeNull();
  });

  it("suppresses the same order id during the five-minute deduplication window", () => {
    const now = 2_100_000_000_000;
    expect(claimAdminOrderNotification("alert-order-a", now)).toBe(true);
    expect(claimAdminOrderNotification("alert-order-a", now + 1_000)).toBe(false);
  });

  it("allows another order and re-allows the same id after expiry", () => {
    const now = 2_100_000_100_000;
    expect(claimAdminOrderNotification("alert-order-b", now)).toBe(true);
    expect(claimAdminOrderNotification("alert-order-c", now + 1_000)).toBe(true);
    expect(
      claimAdminOrderNotification("alert-order-b", now + 5 * 60 * 1000),
    ).toBe(true);
  });

  it("rejects blank ids", () => {
    expect(claimAdminOrderNotification("   ")).toBe(false);
  });
});
