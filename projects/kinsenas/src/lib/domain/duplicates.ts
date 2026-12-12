/**
 * Duplicate finder: transactions that look entered twice, typically from overlapping statements or a manual
 * entry plus an import. Same type, account(s) and amount, and either the same date with matching (or empty)
 * payees, or one day apart with the same payee. Pure; deleting is the user's choice.
 */
import { diffDays } from "./dates";
import { moneyEquals } from "./money";
import { payeesMatch } from "./statement-import";
import { normalizeText } from "./search";
import type { Transaction, WorkspaceData } from "./types";

export type DuplicateGroup = {
  /** Sorted ids: also the key used to mark a group "not duplicates". */
  key: string;
  /** Oldest entry first: the one to keep by default. */
  transactions: Transaction[];
  sameDay: boolean;
};

function samePayee(a: Transaction, b: Transaction): boolean {
  const x = normalizeText(a.payee);
  const y = normalizeText(b.payee);
  if (!x && !y) return true;
  return x === y || payeesMatch(a.payee, b.payee);
}

function alike(a: Transaction, b: Transaction): "day" | "near" | null {
  if (a.type !== b.type || a.accountId !== b.accountId || a.destinationAccountId !== b.destinationAccountId) return null;
  if (!moneyEquals(a.amount, b.amount)) return null;
  const gap = Math.abs(diffDays(a.date, b.date));
  if (gap === 0 && samePayee(a, b)) return "day";
  if (gap === 1 && normalizeText(a.payee) !== "" && samePayee(a, b)) return "near";
  return null;
}

export function findDuplicates(data: Pick<WorkspaceData, "transactions">, notDuplicates: string[] = []): DuplicateGroup[] {
  const sorted = [...data.transactions].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  // Bucket by type, accounts and amount, so only likely pairs are compared.
  const buckets = new Map<string, Transaction[]>();
  for (const transaction of sorted) {
    const key = `${transaction.type}|${transaction.accountId}|${transaction.destinationAccountId ?? ""}|${transaction.amount.toFixed(2)}`;
    buckets.set(key, [...(buckets.get(key) ?? []), transaction]);
  }
  const groups: DuplicateGroup[] = [];
  for (const rows of buckets.values()) {
    if (rows.length < 2) continue;
    const used = new Set<string>();
    for (let i = 0; i < rows.length; i += 1) {
      if (used.has(rows[i].id)) continue;
      const members = [rows[i]];
      let sameDay = true;
      for (let j = i + 1; j < rows.length; j += 1) {
        if (used.has(rows[j].id)) continue;
        const match = alike(rows[i], rows[j]);
        if (!match) continue;
        if (match === "near") sameDay = false;
        members.push(rows[j]);
      }
      if (members.length < 2) continue;
      const key = members.map((item) => item.id).sort().join(",");
      if (notDuplicates.includes(key)) continue;
      members.forEach((item) => used.add(item.id));
      groups.push({ key, transactions: members, sameDay });
    }
  }
  return groups.sort((a, b) => b.transactions[0].date.localeCompare(a.transactions[0].date));
}
