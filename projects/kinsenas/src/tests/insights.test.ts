import { describe, expect, it } from "vitest";
import { detectSubscriptions, subscriptionKey } from "../lib/domain/subscriptions";
import { findDuplicates } from "../lib/domain/duplicates";
import { goalPlan, paydayGap, paydaysUntil } from "../lib/domain/goals";
import { widgetSummary } from "../lib/domain/widget";
import { buildFilledSample } from "../lib/domain/sample";
import { isNetworkError } from "../lib/offline";
import type { Transaction } from "../lib/domain/types";

// Made-up payees and amounts only.
let n = 0;
const tx = (partial: Partial<Transaction>): Transaction => ({
  id: `t${(n += 1)}`,
  type: "expense",
  amount: 100,
  date: "2026-12-01",
  accountId: "a1",
  destinationAccountId: null,
  categoryId: "c1",
  bucketId: "b1",
  payee: "",
  note: "",
  savingsGoalId: null,
  paydaySalary: false,
  createdAt: "2026-12-01T00:00:00Z",
  ...partial,
});

const ledger = (transactions: Transaction[]) => ({ transactions, bills: [], billPayments: [] });

describe("subscription detection", () => {
  const monthly = [
    tx({ payee: "SAMPLESTREAM 1001", amount: 549, date: "2026-09-05" }),
    tx({ payee: "SampleStream 1002", amount: 549, date: "2026-10-05" }),
    tx({ payee: "SAMPLESTREAM", amount: 549, date: "2026-11-04" }),
  ];

  it("finds a steady monthly charge and says when the next one is due", () => {
    const [found] = detectSubscriptions(ledger(monthly), "2026-11-20");
    expect(found).toMatchObject({ key: "samplestream", payee: "SAMPLESTREAM", amount: 549, unit: "month", count: 3, nextDate: "2026-12-04" });
  });

  it("ignores numbers in the payee, but not irregular gaps, varying amounts, or charges that stopped", () => {
    expect(subscriptionKey("Sample Gym #4471 PH")).toBe("sample gym ph");
    const irregular = [...monthly.slice(0, 2), tx({ payee: "SAMPLESTREAM", amount: 549, date: "2026-10-20" })];
    expect(detectSubscriptions(ledger(irregular), "2026-11-20")).toEqual([]);
    const varying = monthly.map((row, index) => ({ ...row, amount: 300 + index * 200 }));
    expect(detectSubscriptions(ledger(varying), "2026-11-20")).toEqual([]);
    expect(detectSubscriptions(ledger(monthly), "2027-01-20")).toEqual([]);
  });

  it("leaves out charges already tracked as a bill, and dismissed ones", () => {
    const bill = { id: "bill", name: "Samplestream", expectedAmount: 549, firstDueDate: "2026-09-05", unit: "month" as const, every: 1, endAfter: null, endDate: null, accountId: null, categoryId: null, bucketId: null, principal: null };
    expect(detectSubscriptions({ ...ledger(monthly), bills: [bill] }, "2026-11-20")).toEqual([]);
    expect(detectSubscriptions(ledger(monthly), "2026-11-20", ["samplestream"])).toEqual([]);
  });

  it("finds weekly ones, and a yearly one from two charges", () => {
    const weekly = ["2026-11-02", "2026-11-09", "2026-11-16"].map((date) => tx({ payee: "Sample Laundry", amount: 120, date }));
    expect(detectSubscriptions(ledger(weekly), "2026-11-18")[0]).toMatchObject({ unit: "week", nextDate: "2026-11-23" });
    const yearly = ["2025-11-30", "2026-11-30"].map((date) => tx({ payee: "Sample Domain", amount: 800, date }));
    expect(detectSubscriptions(ledger(yearly), "2026-12-01")[0]).toMatchObject({ unit: "year", nextDate: "2027-11-30" });
  });
});

describe("duplicate finder", () => {
  it("groups the same account, type and amount on one day with matching payees", () => {
    const a = tx({ payee: "Sample Mart", amount: 250, date: "2026-12-02", createdAt: "2026-12-02T01:00:00Z" });
    const b = tx({ payee: "SAMPLE MART", amount: 250, date: "2026-12-02", createdAt: "2026-12-03T01:00:00Z" });
    const other = tx({ payee: "Sample Mart", amount: 250, date: "2026-12-02", accountId: "a2" });
    const [group, ...rest] = findDuplicates({ transactions: [b, other, a] });
    expect(rest).toEqual([]);
    expect(group.transactions.map((item) => item.id)).toEqual([a.id, b.id]);
    expect(group.sameDay).toBe(true);
  });

  it("matches a cut-off payee and a day's gap, but not an empty payee a day apart", () => {
    const a = tx({ payee: "Sample Hardware Supply", amount: 90, date: "2026-12-04" });
    const b = tx({ payee: "Sample Hardware…", amount: 90, date: "2026-12-05" });
    expect(findDuplicates({ transactions: [a, b] })[0].sameDay).toBe(false);
    const c = tx({ payee: "", amount: 40, date: "2026-12-04" });
    const d = tx({ payee: "", amount: 40, date: "2026-12-05" });
    expect(findDuplicates({ transactions: [c, d] })).toEqual([]);
  });

  it("skips groups marked not duplicates", () => {
    const a = tx({ payee: "Sample Cafe", amount: 75, date: "2026-12-06" });
    const b = tx({ payee: "Sample Cafe", amount: 75, date: "2026-12-06" });
    const [group] = findDuplicates({ transactions: [a, b] });
    expect(findDuplicates({ transactions: [a, b] }, [group.key])).toEqual([]);
  });
});

describe("goals with deadlines", () => {
  const paydays = ["2026-11-15", "2026-11-30", "2026-12-15", "2026-12-30"];
  const goal = { id: "g", name: "Sample laptop", targetAmount: 30000, savedAmount: 6000, targetDate: "2027-03-31" };
  const period = { start: "2026-11-30", end: "2026-12-14" };

  it("counts the set paydays, then estimates past the schedule", () => {
    expect(paydayGap(paydays)).toBe(15);
    expect(paydayGap([])).toBe(15);
    // This period, Dec 15, Dec 30, then (Mar 31 - Dec 30) / 15 = 6 more.
    expect(paydaysUntil(paydays, "2026-12-01", "2027-03-31")).toBe(9);
  });

  it("spreads what's left over the paydays and checks this period's savings", () => {
    const plan = goalPlan(goal, { paydays, transactions: [] }, "2026-12-01", period);
    expect(plan).toMatchObject({ state: "planned", remaining: 24000, paydaysLeft: 9, perPayday: 2666.67, thisPeriod: 0, onTrack: false });
    const saved = tx({ type: "transfer", amount: 2700, date: "2026-12-01", destinationAccountId: "a2", savingsGoalId: "g" });
    const after = goalPlan({ ...goal, savedAmount: 8700 }, { paydays, transactions: [saved] }, "2026-12-01", period);
    expect(after).toMatchObject({ state: "planned", perPayday: 2666.67, thisPeriod: 2700, onTrack: true });
  });

  it("says when a goal is reached, has no date, or missed its date", () => {
    expect(goalPlan({ ...goal, savedAmount: 30000 }, { paydays, transactions: [] }, "2026-12-01", period).state).toBe("done");
    expect(goalPlan({ ...goal, targetDate: null }, { paydays, transactions: [] }, "2026-12-01", period).state).toBe("open");
    expect(goalPlan({ ...goal, targetDate: "2026-11-01" }, { paydays, transactions: [] }, "2026-12-01", period)).toEqual({ state: "overdue", remaining: 24000 });
  });
});

describe("home screen widget", () => {
  it("shows left to spend, days to payday and the next bill", () => {
    const data = buildFilledSample();
    const today = data.paydays.slice().sort()[0];
    const summary = widgetSummary(data, today);
    expect(summary.label).toBe("Left to spend");
    expect(summary.detail).toMatch(/days to payday|Last day before payday/);
    expect(summary.next).toMatch(/^Next: |No bills due soon/);
  });

  it("asks for paydays when there are none", () => {
    const data = { ...buildFilledSample(), paydays: [] };
    expect(widgetSummary(data, "2026-12-01")).toMatchObject({ amount: "No plan yet", detail: "Set your paydays in Kinsenas" });
  });
});

describe("offline", () => {
  it("tells a lost connection from a refused change", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("AuthRetryableFetchError: fetch failed"))).toBe(true);
    expect(isNetworkError(new Error("Choose an account."))).toBe(false);
  });
});
