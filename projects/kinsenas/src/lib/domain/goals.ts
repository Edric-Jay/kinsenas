/**
 * Goals with deadlines: how much to set aside each payday to reach a savings goal by its target date, and
 * whether this payday's contributions keep it on track. Pure.
 */
import { diffDays } from "./dates";
import { roundMoney } from "./money";
import type { Period, SavingsGoal, WorkspaceData } from "./types";

export type GoalPlan =
  | { state: "done" }
  | { state: "open"; remaining: number }
  | { state: "overdue"; remaining: number }
  | {
      state: "planned";
      remaining: number;
      paydaysLeft: number;
      perPayday: number;
      /** Saved to this goal in the current payday period. */
      thisPeriod: number;
      onTrack: boolean;
    };

const DEFAULT_GAP = 15;

/** Typical days between paydays, from the schedule (twice a month when unknown). */
export function paydayGap(paydays: string[]): number {
  const sorted = [...paydays].sort();
  const gaps = sorted.slice(1).map((day, index) => diffDays(day, sorted[index])).filter((gap) => gap > 0 && gap <= 62);
  if (gaps.length === 0) return DEFAULT_GAP;
  const recent = gaps.slice(-6);
  return Math.max(7, Math.round(recent.reduce((sum, gap) => sum + gap, 0) / recent.length));
}

/** Paydays from tomorrow up to the target date: the set ones, then estimated past the schedule. The current period counts as one. */
export function paydaysUntil(paydays: string[], today: string, target: string): number {
  const known = paydays.filter((day) => day > today && day <= target).sort();
  const lastKnown = [...paydays].sort().pop() ?? today;
  const from = lastKnown > today ? lastKnown : today;
  const estimated = target > from ? Math.floor(diffDays(target, from) / paydayGap(paydays)) : 0;
  return 1 + known.length + estimated;
}

export function goalPlan(
  goal: SavingsGoal,
  data: Pick<WorkspaceData, "paydays" | "transactions">,
  today: string,
  period: Period | null,
): GoalPlan {
  const remaining = roundMoney(goal.targetAmount - goal.savedAmount);
  if (remaining <= 0) return { state: "done" };
  if (!goal.targetDate) return { state: "open", remaining };
  if (goal.targetDate < today) return { state: "overdue", remaining };
  const thisPeriod = period
    ? roundMoney(
        data.transactions
          .filter((item) => item.type === "transfer" && item.savingsGoalId === goal.id && item.date >= period.start && item.date <= period.end)
          .reduce((sum, item) => sum + item.amount, 0),
      )
    : 0;
  // Spread what was left at the start of this period, so saving this period does not raise the target.
  const paydaysLeft = paydaysUntil(data.paydays, today, goal.targetDate);
  const perPayday = roundMoney((remaining + thisPeriod) / paydaysLeft);
  return { state: "planned", remaining, paydaysLeft, perPayday, thisPeriod, onTrack: thisPeriod + 0.005 >= perPayday };
}
