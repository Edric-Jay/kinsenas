/**
 * Subscription detection: expenses to the same payee, for about the same amount, at a steady weekly, monthly
 * or yearly rhythm, still running, and not already tracked as a bill. Pure; the Planner offers each one as a
 * bill.
 */
import { addDays, diffDays } from "./dates";
import { roundMoney } from "./money";
import { payeeKey } from "./payee-rules";
import type { BillUnit, Transaction, WorkspaceData } from "./types";

export type Subscription = {
  /** Stable while the payee stays the same: used to dismiss it. */
  key: string;
  payee: string;
  amount: number;
  unit: Exclude<BillUnit, "once">;
  count: number;
  lastDate: string;
  nextDate: string;
  accountId: string;
  categoryId: string | null;
  bucketId: string | null;
};

const RHYTHMS: { unit: Subscription["unit"]; min: number; max: number; days: number }[] = [
  { unit: "week", min: 6, max: 8, days: 7 },
  { unit: "month", min: 26, max: 35, days: 30 },
  { unit: "year", min: 350, max: 380, days: 365 },
];

/** The payee without numbers (order and card numbers change on every charge). */
export function subscriptionKey(payee: string): string {
  return payeeKey(payee).replace(/\b[a-z]*\d[a-z\d]*\b/g, " ").replace(/\s+/g, " ").trim();
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function nextDateFor(unit: Subscription["unit"], last: string): string {
  if (unit === "week") return addDays(last, 7);
  const [y, m, d] = last.split("-").map(Number);
  const months = unit === "month" ? 1 : 12;
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
}

type Data = Pick<WorkspaceData, "transactions" | "bills" | "billPayments">;

export function detectSubscriptions(data: Data, today: string, dismissed: string[] = []): Subscription[] {
  const billed = new Set(data.billPayments.map((payment) => payment.transactionId).filter(Boolean));
  const billNames = data.bills.map((bill) => subscriptionKey(bill.name)).filter((name) => name.length >= 3);
  const groups = new Map<string, Transaction[]>();
  for (const transaction of data.transactions) {
    if (transaction.type !== "expense" || transaction.date > today) continue;
    const key = subscriptionKey(transaction.payee);
    if (key.length < 3) continue;
    groups.set(key, [...(groups.get(key) ?? []), transaction]);
  }
  const found: Subscription[] = [];
  for (const [key, rows] of groups) {
    if (dismissed.includes(key)) continue;
    if (rows.some((row) => billed.has(row.id))) continue;
    if (billNames.some((name) => ` ${key} `.includes(` ${name} `) || ` ${name} `.includes(` ${key} `))) continue;
    // One charge per date: two on one day are a purchase, not a rhythm.
    const byDate = [...new Map(rows.map((row) => [row.date, row])).values()].sort((a, b) => a.date.localeCompare(b.date));
    const recent = byDate.slice(-6);
    if (recent.length < 2) continue;
    const gaps = recent.slice(1).map((row, index) => diffDays(row.date, recent[index].date));
    const rhythm = RHYTHMS.find((item) => gaps.every((gap) => gap >= item.min && gap <= item.max));
    if (!rhythm) continue;
    // Weekly and monthly need three charges; a yearly one is believable from two.
    if (rhythm.unit !== "year" && recent.length < 3) continue;
    const typical = median(recent.map((row) => row.amount));
    if (recent.some((row) => Math.abs(row.amount - typical) > Math.max(1, typical * 0.15))) continue;
    const last = recent[recent.length - 1];
    // Still running: the last charge is no more than one and a half rhythms ago.
    if (diffDays(today, last.date) > rhythm.days * 1.5) continue;
    found.push({
      key,
      // Shown and offered as the bill name without the order or card numbers.
      payee: last.payee.replace(/[#*]?\b[A-Za-z]*\d[\w-]*\b/g, " ").replace(/\s+/g, " ").trim() || last.payee.trim(),
      amount: roundMoney(last.amount),
      unit: rhythm.unit,
      count: recent.length,
      lastDate: last.date,
      nextDate: nextDateFor(rhythm.unit, last.date),
      accountId: last.accountId,
      categoryId: last.categoryId,
      bucketId: last.bucketId,
    });
  }
  return found.sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.payee.localeCompare(b.payee));
}
