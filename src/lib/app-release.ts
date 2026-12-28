// بيانات تطبيق Android. لا يُعد وجود إعدادات الإصدار دليلاً على وجود APK منشور.
export const APP_RELEASE = {
  packageId: "com.alnaqeep.portal",
  versionName: "2.2.1",
  versionCode: 4,
  downloadPath: "/api/public/download/android",
  notes: [
    "لم يُنشر APK موقّع بعد؛ التوزيع المتاح حاليًا هو نسخة الويب القابلة للتثبيت (PWA).",
  ],
} as const;

/**
 * لا تُنشئ رابط تنزيل افتراضيًا إلى مستودع قديم أو غير مملوك.
 * لا يُفعّل APK إلا بعد ضبط ANDROID_APK_URL أو ANDROID_RELEASE_REPO ونشر إصدار موقّع.
 */
export function resolveApkUrl(): string | null {
  const direct = process.env["ANDROID_APK_URL"]?.trim();
  if (direct) return direct;

  const repo = process.env["ANDROID_RELEASE_REPO"]?.trim();
  if (!repo) return null;

  return `https://github.com/${repo}/releases/latest/download/alnaqeep-portal-release.apk`;
}
