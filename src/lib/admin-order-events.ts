/** حراسة تنبيهات الطلبات؛ إشعار جديد لا ينتج إلا عن INSERT حقيقي. */
export interface AdminOrderInsert {
  id: string;
  code: string;
  number: string;
}

const ALERT_TTL_MS = 5 * 60 * 1000;
const STORAGE_PREFIX = "admin-order-alert:";
const seenInMemory = new Map<string, number>();

function readText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

/** لا نقبل polling/online أو أي حدث لا يحمل هوية public.orders INSERT كاملة. */
export function readAdminOrderInsert(payload: unknown): AdminOrderInsert | null {
  if (!payload || typeof payload !== "object") return null;

  const event = payload as Record<string, unknown>;
  if (
    event.schema !== "public" ||
    event.table !== "orders" ||
    event.eventType !== "INSERT"
  ) {
    return null;
  }

  const row = event.new;
  if (!row || typeof row !== "object") return null;

  const order = row as Record<string, unknown>;
  const id = readText(order.id);
  if (!id) return null;

  return {
    id,
    code: readText(order.order_code),
    number: readText(order.order_number),
  };
}

/** تخفيف تكرار الطلب داخل التبويب وعبر التبويبات؛ لا يضمن exactly-once موزعًا. */
export function claimAdminOrderNotification(
  orderId: string,
  now = Date.now(),
): boolean {
  const id = readText(orderId);
  if (!id || !Number.isFinite(now)) return false;

  const memoryAt = seenInMemory.get(id);
  if (memoryAt != null && now >= memoryAt && now - memoryAt < ALERT_TTL_MS) {
    return false;
  }

  const storageKey = STORAGE_PREFIX + id;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(storageKey);
      const storedAt = raw === null ? Number.NaN : Number(raw);
      if (
        Number.isFinite(storedAt) &&
        storedAt > 0 &&
        now >= storedAt &&
        now - storedAt < ALERT_TTL_MS
      ) {
        seenInMemory.set(id, storedAt);
        return false;
      }

      localStorage.setItem(storageKey, String(now));
      pruneStoredAlerts(now);
    }
  } catch {
    /* تخزين محظور: حماية ذاكرة التبويب تظل فعالة. */
  }

  seenInMemory.set(id, now);
  pruneMemoryAlerts(now);
  return true;
}

function pruneMemoryAlerts(now: number): void {
  for (const [id, at] of seenInMemory) {
    if (now < at || now - at >= ALERT_TTL_MS) {
      seenInMemory.delete(id);
    }
  }

  while (seenInMemory.size > 500) {
    const oldest = seenInMemory.keys().next().value;
    if (oldest == null) break;
    seenInMemory.delete(oldest);
  }
}

function pruneStoredAlerts(now: number): void {
  if (typeof localStorage === "undefined") return;

  const entries: Array<{ key: string; at: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(STORAGE_PREFIX)) continue;

    const raw = localStorage.getItem(key);
    const at = raw === null ? Number.NaN : Number(raw);
    if (!Number.isFinite(at) || at <= 0 || now < at || now - at >= ALERT_TTL_MS) {
      localStorage.removeItem(key);
      i--;
      continue;
    }

    entries.push({ key, at });
  }

  entries.sort((a, b) => a.at - b.at);
  while (entries.length > 150) {
    const oldest = entries.shift();
    if (oldest) localStorage.removeItem(oldest.key);
  }
}
