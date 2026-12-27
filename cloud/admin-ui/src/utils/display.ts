import type { DataRow } from "../types";

export function field(row: DataRow, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === "object"
          ? (value as DataRow)[key]
          : undefined,
      row,
    );
}
export function text(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return value.toLocaleString("zh-CN");
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter(item => typeof item === "string" || typeof item === "number").join("、") || "—";
  return "—";
}
export function date(value: unknown) {
  if (!value || !["string", "number"].includes(typeof value)) return "—";
  const parsed = new Date(value as string | number);
  return Number.isNaN(parsed.getTime())
    ? "—"
    : new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "short",
        timeStyle: "short",
        hour12: false,
      }).format(parsed);
}
export function canRetry(row: DataRow) {
  const status = String(row.status ?? row.state);
  if (
    row.retryable === false ||
    row.deliveryUnknown === true ||
    row.deliveredAt ||
    row.delivered_at ||
    ["delivery_unknown", "sending", "leased", "delivered", "sent"].includes(
      status,
    )
  )
    return false;
  if (status === "scheduled")
    return (
      typeof (row.last_error ?? row.reason) === "string" &&
      String(row.last_error ?? row.reason).trim().length > 0
    );
  return ["failed", "dead", "dead_letter"].includes(status);
}
export function validTimezone(value: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
