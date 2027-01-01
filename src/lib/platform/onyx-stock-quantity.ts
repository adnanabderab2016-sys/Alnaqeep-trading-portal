export function parseVerifiedStockQuantity(balance: unknown, quantity: unknown): number | null {
  const raw = balance !== null && balance !== undefined && balance !== "" ? balance : quantity;
  if (raw === null || raw === undefined || raw === "") return null;

  let parsed: number;
  if (typeof raw === "number") {
    parsed = raw;
  } else {
    const normalized = String(raw).replace(/[,،\s]/g, "");
    if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
    parsed = Number(normalized);
  }

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
