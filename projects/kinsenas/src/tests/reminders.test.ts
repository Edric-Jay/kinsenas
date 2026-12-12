import { describe, expect, it } from "vitest";
import { cleanReminderSettings, DEFAULT_REMINDERS, planReminders, reminderId, REMINDER_MAX } from "../lib/domain/reminders";
import { sharedKind } from "../lib/native/share";
import type { Bill, WorkspaceData } from "../lib/domain/types";

// Made-up bills and paydays only.
const bill = (partial: Partial<Bill>): Bill => ({
  id: "bill-1",
  name: "Sample Internet",
  expectedAmount: 1500,
  firstDueDate: "2026-12-14",
  unit: "month",
  every: 1,
  endAfter: null,
  endDate: null,
  accountId: null,
  categoryId: null,
  bucketId: null,
  principal: null,
  ...partial,
});

const data = (bills: Bill[], extra: Partial<WorkspaceData> = {}) => ({
  currency: "PHP",
  paydays: ["2026-12-15", "2026-12-30", "2027-03-15"],
  bills,
  billPayments: [],
  transactions: [],
  ...extra,
});

const on = { ...DEFAULT_REMINDERS, enabled: true };
const NOW = { date: "2026-12-12", time: "08:00" };

describe("reminder planning", () => {
  it("plans nothing when off", () => {
    expect(planReminders(data([bill({})]), DEFAULT_REMINDERS, NOW)).toEqual([]);
  });

  it("reminds the chosen days before each unpaid due date, and on paydays, within 45 days", () => {
    const plan = planReminders(data([bill({})]), on, NOW);
    expect(plan.map(({ at, title, body, route }) => ({ at, title, body, route }))).toEqual([
      { at: "2026-12-13T09:00", title: "Sample Internet is due tomorrow", body: "₱1,500.00 to pay.", route: "/planner" },
      { at: "2026-12-15T09:00", title: "It's payday", body: "Review this period: salary, plan, limits, bills and goals.", route: "/review" },
      { at: "2026-12-30T09:00", title: "It's payday", body: "Review this period: salary, plan, limits, bills and goals.", route: "/review" },
      { at: "2027-01-13T09:00", title: "Sample Internet is due tomorrow", body: "₱1,500.00 to pay.", route: "/planner" },
    ]);
  });

  it("still reminds a due date closer than the lead time, and never at a time already past", () => {
    const week = { ...on, daysBefore: 7, paydays: false };
    expect(planReminders(data([bill({})]), week, NOW)[0]).toMatchObject({ at: "2026-12-12T09:00", title: "Sample Internet is due in 2 days" });
    const late = planReminders(data([bill({})]), week, { date: "2026-12-12", time: "10:00" });
    expect(late[0]).toMatchObject({ at: "2026-12-13T09:00", title: "Sample Internet is due tomorrow" });
    const dueToday = planReminders(data([bill({ firstDueDate: "2026-12-12", endAfter: 1 })]), { ...on, paydays: false }, { date: "2026-12-12", time: "10:00" });
    expect(dueToday).toEqual([]);
  });

  it("skips paid and skipped due dates and says what is left on a partly paid one", () => {
    const ledger = {
      billPayments: [
        { id: "p1", billId: "bill-1", occurrenceDate: "2026-12-14", status: "paid" as const, transactionId: "t1", periodStart: "2026-11-30" },
        { id: "p2", billId: "bill-1", occurrenceDate: "2027-01-14", status: "skipped" as const, transactionId: null, periodStart: null },
      ],
      transactions: [{ id: "t1", type: "expense" as const, amount: 500, date: "2026-12-10", accountId: "a", destinationAccountId: null, categoryId: null, bucketId: null, payee: "", note: "", savingsGoalId: null, paydaySalary: false, createdAt: "" }],
    };
    const plan = planReminders(data([bill({})], ledger), { ...on, paydays: false }, NOW);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ title: "Sample Internet is due tomorrow", body: "₱1,000.00 left to pay of ₱1,500.00." });
  });

  it("keeps ids stable and caps the count", () => {
    expect(reminderId("bill:a:2026-12-14")).toBe(reminderId("bill:a:2026-12-14"));
    expect(reminderId("bill:a:2026-12-14")).not.toBe(reminderId("bill:a:2027-01-14"));
    expect(reminderId("x")).toBeGreaterThan(0);
    const many = Array.from({ length: 80 }, (_, index) => bill({ id: `b${index}`, unit: "week" }));
    expect(planReminders(data(many), on, NOW)).toHaveLength(REMINDER_MAX);
  });

  it("cleans stored settings", () => {
    expect(cleanReminderSettings({ enabled: true, daysBefore: 5, time: "25:00", paydays: false })).toEqual({ enabled: true, daysBefore: 1, time: "09:00", paydays: false });
    expect(cleanReminderSettings(null)).toEqual(DEFAULT_REMINDERS);
  });
});

describe("shared files", () => {
  const file = (name: string, type: string) => new File(["x"], name, { type });
  it("tells statements, images and mixes apart", () => {
    expect(sharedKind([file("a.pdf", "application/pdf")])).toBe("statement");
    expect(sharedKind([file("a.csv", "text/csv")])).toBe("statement");
    expect(sharedKind([file("a.jpg", "image/jpeg"), file("b.png", "")])).toBe("images");
    expect(sharedKind([file("a.jpg", "image/jpeg"), file("a.pdf", "application/pdf")])).toBe("mixed");
  });
});
