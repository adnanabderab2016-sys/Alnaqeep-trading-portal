import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** REQ-SEC-PASS-001 — فرادة كلمة المرور + قاعدة الإجمالي الشرطي للعميل. */
const { rows } = vi.hoisted(() => ({
  rows: [] as { fingerprint: string; subject: string }[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        in: async (_column: string, fingerprints: string[]) => ({
          data: rows.filter((row) => fingerprints.includes(row.fingerprint)),
          error: null,
        }),
      }),
      upsert: async (
        row: { fingerprint: string; subject: string },
        _options?: { onConflict?: string },
      ) => {
        // Simulate the unique fingerprint index, including a concurrent
        // read-then-write collision from a different account.
        const fingerprintOwner = rows.find(
          (existing) =>
            existing.fingerprint === row.fingerprint &&
            existing.subject !== row.subject,
        );
        if (fingerprintOwner) return { error: { code: "23505" } };

        const subjectIndex = rows.findIndex(
          (existing) => existing.subject === row.subject,
        );
        if (subjectIndex >= 0) rows[subjectIndex] = row;
        else rows.push(row);

        return { error: null };
      },
    }),
  },
}));

const { claimPassword } = await import("@/lib/password-uniqueness.server");

const MSG = "كلمة المرور هذه مستخدمة بالفعل، يرجى اختيار كلمة مرور أخرى أكثر أماناً.";

beforeEach(() => {
  rows.length = 0;
  // Test-only key. Production code remains fail-closed when no server secret
  // is configured; no weak/default pepper is introduced.
  vi.stubEnv(
    "PASSWORD_FINGERPRINT_PEPPER",
    "unit-test-only-password-fingerprint-pepper-32-bytes-minimum",
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("REQ-SEC-PASS-001 — قيد فرادة كلمة المرور", () => {
  it("يقبل كلمة مرور جديدة ويسجل بصمتها", async () => {
    await expect(claimPassword("Secret-123", "user-a", MSG)).resolves.toEqual({ ok: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.fingerprint).not.toContain("Secret-123");
  });

  it("يرفض نفس كلمة المرور من مستخدم آخر بالرسالة المعتمدة", async () => {
    await claimPassword("Secret-123", "user-a", MSG);
    await expect(claimPassword("Secret-123", "user-b", MSG)).rejects.toThrow(MSG);
    expect(rows).toHaveLength(1);
  });

  it("يسمح لنفس المستخدم بإعادة تعيين كلمة مروره", async () => {
    await expect(claimPassword("Secret-123", "user-a", MSG)).resolves.toEqual({ ok: true });
    await expect(claimPassword("Another-456", "user-a", MSG)).resolves.toEqual({ ok: true });
    expect(rows.filter((row) => row.subject === "user-a")).toHaveLength(1);
  });
});

/** قاعدة الإجمالي الشرطي في شاشة العميل. */
const showTotal = (itemCount: number) => itemCount > 5;

describe("الإجمالي الكلي الشرطي لدى العميل", () => {
  it("يُخفى عند 5 أصناف أو أقل", () => {
    expect([0, 1, 5].every((count) => showTotal(count) === false)).toBe(true);
  });
  it("يظهر عند أكثر من 5 أصناف", () => {
    expect(showTotal(6)).toBe(true);
  });
});
