/** The home screen widget's four lines, from the workspace. Pure. */
import { openDueDates, occurrenceInfo } from "./bills";
import { addDays, diffDays, formatDisplayDate } from "./dates";
import { formatMoney } from "./money";
import { periodContaining } from "./periods";
import { paydayForecast } from "./plan";
import type { WorkspaceData } from "./types";

export type WidgetSummary = { label: string; amount: string; detail: string; next: string };

export function widgetSummary(data: WorkspaceData, today: string): WidgetSummary {
  const period = periodContaining(data.paydays, today);
  let amount = "No plan yet";
  let detail = "Set your paydays in Kinsenas";
  if (period) {
    const forecast = paydayForecast(data, period);
    if (forecast.leftToSpend !== null) amount = formatMoney(forecast.leftToSpend, data.currency);
    const days = diffDays(period.end, today) + 1;
    detail = days <= 1 ? "Last day before payday" : `${days} days to payday`;
  }
  const next = data.bills
    .flatMap((bill) => openDueDates(bill, data, today, addDays(today, 45)).map((date) => ({ bill, date })))
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  let nextLine = "No bills due soon";
  if (next) {
    const info = occurrenceInfo(next.bill, next.date, data);
    const left = Math.max(0, info.expected - info.paid);
    const when = next.date === today ? "today" : next.date === addDays(today, 1) ? "tomorrow" : formatDisplayDate(next.date);
    nextLine = `Next: ${next.bill.name} ${formatMoney(left, data.currency)}, ${when}`;
  }
  return { label: "Left to spend", amount, detail, next: nextLine };
}

export const SIGNED_OUT_WIDGET: WidgetSummary = { label: "Kinsenas", amount: "Open Kinsenas", detail: "Sign in to see your budget", next: "" };
