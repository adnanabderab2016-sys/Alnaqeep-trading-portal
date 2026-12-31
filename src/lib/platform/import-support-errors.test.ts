import { describe, expect, it } from "vitest";
import { classifyAppError, normalizeError } from "@/lib/errors/app-error";
import { ImportPlatformError } from "./import.service";

describe("import support error reporting", () => {
  it("keeps gateway details out of the UI and preserves a support reference", () => {
    const failure = new ImportPlatformError(
      "gate_failed",
      "PostgREST permission denied: internal gateway detail",
    );

    const classified = classifyAppError(failure, { referenceId: "AMR-IMPORT-1" });
    expect(classified.message).toBe(
      "تعذر التحقق من بوابة الاستيراد قبل البدء. لم تبدأ كتابة البيانات؛ راجع مرجع الدعم. — مرجع الدعم: AMR-IMPORT-1",
    );
    expect(classified.message).not.toContain("PostgREST");
    expect(classified.message).not.toContain("permission denied");

    const normalized = normalizeError(failure, { module: "admin.data-center.apply" });
    expect(normalized.request_id).toBe(normalized.context?.supportReferenceId);
    expect(normalized.code).toBe("gate_failed");
  });

  it("shows a validated import message while preserving the support reference", () => {
    const failure = new ImportPlatformError(
      "category_lookup_failed",
      "تعذر قراءة التصنيفات الحالية؛ أُوقف الاستيراد قبل كتابة المنتجات.",
    );

    const classified = classifyAppError(failure, { referenceId: "AMR-IMPORT-2" });
    expect(classified.message).toBe(
      "تعذر قراءة التصنيفات الحالية؛ أُوقف الاستيراد قبل كتابة المنتجات. — مرجع الدعم: AMR-IMPORT-2",
    );
  });
});
