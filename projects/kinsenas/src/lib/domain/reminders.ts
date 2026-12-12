/**
 * Plans the phone notifications for bills and paydays. Pure: the native layer only hands the result to
 * Android. Times are local wall-clock times ("YYYY-MM-DDTHH:MM"), the way the user set them.
 */
import { occurrenceInfo, openDueDates } from "./bills";
import { addDays, diffDays } from "./dates";
import { formatMoney, roundMoney } from "./money";
import type { WorkspaceData } from "./types";

export type ReminderSettings = {
  enabled: boolean;
  /** Days before a due date: 0 is the due date itself. */
  daysBefore: number;
  /** "HH:MM", 24-hour. */
  time: string;
  paydays: boolean;
};

export const DEFAULT_REMINDERS: ReminderSettings = { enabled: false, daysBefore: 1, time: "09:00", paydays: true };

export const REMINDER_DAY_CHOICES = [0, 1, 2, 3, 7] as const;

/** How far ahead notifications are scheduled; they are planned again whenever the app opens or data changes. */
export const REMINDER_HORIZON_DAYS = 45;
export const REMINDER_MAX = 60;

export type PlannedReminder = {
  id: number;
  at: string;
  title: string;
  body: string;
  route: string;
  /** Set on bill reminders, for the "Mark paid" button. */
  bill?: { id: string; dueDate: string };
};

/** Settings read from storage, with anything missing or invalid replaced by the default. */
export function cleanReminderSettings(raw: unknown): ReminderSettings {
  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const days = Number(value.daysBefore);
  return {
    enabled: value.enabled === true,
    daysBefore: (REMINDER_DAY_CHOICES as readonly number[]).includes(days) ? days : DEFAULT_REMINDERS.daysBefore,
    time: typeof value.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time) ? value.time : DEFAULT_REMINDERS.time,
    paydays: value.paydays !== false,
  };
}

/** A stable positive 31-bit id per reminder, so planning again replaces rather than duplicates. */
export function reminderId(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 1) || 1;
}

function whenText(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

export function planReminders(
  data: Pick<WorkspaceData, "bills" | "billPayments" | "transactions" | "paydays" | "currency">,
  settings: ReminderSettings,
  now: { date: string; time: string },
): PlannedReminder[] {
  if (!settings.enabled) return [];
  const horizon = addDays(now.date, REMINDER_HORIZON_DAYS);
  // A reminder whose day has come but whose time has passed is not sent late.
  const notPast = (date: string) => date > now.date || (date === now.date && settings.time > now.time);
  const planned: PlannedReminder[] = [];

  for (const bill of data.bills) {
    for (const due of openDueDates(bill, data, now.date, horizon)) {
      // A due date closer than the chosen lead time is still reminded, on the first day that is not past.
      let day = addDays(due, -settings.daysBefore);
      if (day < now.date) day = now.date;
      if (!notPast(day)) {
        if (day >= due) continue;
        day = addDays(day, 1);
      }
      const info = occurrenceInfo(bill, due, data);
      const left = roundMoney(Math.max(0, bill.expectedAmount - info.paid));
      const amount = formatMoney(left, data.currency);
      planned.push({
        id: reminderId(`bill:${bill.id}:${due}`),
        at: `${day}T${settings.time}`,
        title: `${bill.name} is due ${whenText(diffDays(due, day))}`,
        body: info.state === "partly" ? `${amount} left to pay of ${formatMoney(bill.expectedAmount, data.currency)}.` : `${amount} to pay.`,
        route: "/planner",
        bill: { id: bill.id, dueDate: due },
      });
    }
  }

  if (settings.paydays) {
    for (const payday of data.paydays) {
      if (payday < now.date || payday > horizon || !notPast(payday)) continue;
      planned.push({
        id: reminderId(`payday:${payday}`),
        at: `${payday}T${settings.time}`,
        title: "It's payday",
        body: "Review this period: salary, plan, limits, bills and goals.",
        route: "/review",
      });
    }
  }

  return planned.sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id).slice(0, REMINDER_MAX);
}
