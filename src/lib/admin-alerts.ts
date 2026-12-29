// Admin alert preferences + helpers for sound + desktop notifications.

const SOUND_KEY = "admin_alert_sound";
const DESKTOP_KEY = "admin_alert_desktop";

/** منع تكرار تنبيه الطلب نفسه عند إعادة بث Supabase Realtime أو إعادة الاتصال. */
const recentOrderAlerts = new Map<string, number>();
const ORDER_ALERT_DEDUPE_MS = 60 * 60 * 1000;

export function claimNewOrderAlert(orderId: string, now = Date.now()): boolean {
  const id = String(orderId ?? "").trim();
  if (!id) return false;

  for (const [key, at] of recentOrderAlerts) {
    if (now - at > ORDER_ALERT_DEDUPE_MS) recentOrderAlerts.delete(key);
  }
  if (recentOrderAlerts.has(id)) return false;

  recentOrderAlerts.set(id, now);
  while (recentOrderAlerts.size > 500) {
    const oldest = recentOrderAlerts.keys().next().value;
    if (!oldest) break;
    recentOrderAlerts.delete(oldest);
  }
  return true;
}

/** للاختبارات فقط. */
export function _resetRecentOrderAlertsForTests(): void {
  recentOrderAlerts.clear();
}

export function getSoundEnabled(): boolean {
  if (typeof localStorage === "undefined") return true;
  return localStorage.getItem(SOUND_KEY) !== "0";
}
export function setSoundEnabled(v: boolean) {
  localStorage.setItem(SOUND_KEY, v ? "1" : "0");
}
export function getDesktopEnabled(): boolean {
  if (typeof localStorage === "undefined") return true;
  return localStorage.getItem(DESKTOP_KEY) !== "0";
}
export function setDesktopEnabled(v: boolean) {
  localStorage.setItem(DESKTOP_KEY, v ? "1" : "0");
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === "undefined") return "denied";
  if (Notification.permission === "default") {
    try { return await Notification.requestPermission(); } catch { return "denied"; }
  }
  return Notification.permission;
}

export function playBeep() {
  if (!getSoundEnabled()) return;
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx: AudioContext = new Ctx();
    const play = (freq: number, start: number, dur: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, ctx.currentTime + start);
      gain.gain.linearRampToValueAtTime(0.18, ctx.currentTime + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + dur + 0.02);
    };
    play(880, 0, 0.18);
    play(1320, 0.18, 0.22);
    setTimeout(() => ctx.close().catch(() => {}), 700);
  } catch {}
}

export function showDesktopNotification(title: string, body: string, onClick?: () => void) {
  if (!getDesktopEnabled()) return;
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "admin-order",
      requireInteraction: false,
    });
    n.onclick = () => {
      window.focus();
      onClick?.();
      n.close();
    };
  } catch {}
}
