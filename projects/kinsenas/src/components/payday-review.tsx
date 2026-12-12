"use client";

import { CalendarCheck, Check, ChevronRight, Circle } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageGate } from "@/components/screens";
import { Badge, Button, Card, SectionTitle } from "@/components/ui";
import { useWorkspace } from "@/components/workspace";
import { openDueDates, occurrenceInfo, unpaidOverdue } from "@/lib/domain/bills";
import { diffDays, formatDisplayDate, formatPeriodLabel, todayISO } from "@/lib/domain/dates";
import { goalPlan } from "@/lib/domain/goals";
import { formatMoney, roundMoney } from "@/lib/domain/money";
import { paydayForecast } from "@/lib/domain/plan";
import { detectSubscriptions } from "@/lib/domain/subscriptions";
import type { Period } from "@/lib/domain/types";
import { addToLocalList, DISMISSED_SUBSCRIPTIONS, removeFromLocalList, REVIEWED_PAYDAYS, useLocalList } from "@/lib/local-list";
import { cn } from "@/lib/utils";

function Step({ done, title, detail, children }: { done: boolean; title: string; detail: string; children?: ReactNode }) {
  return (
    <li className="group flex items-start gap-3">
      <span
        aria-hidden="true"
        className={cn("mt-3 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", done ? "bg-positive text-surface" : "bg-surface-muted text-muted-foreground")}
      >
        {done ? <Check className="h-4 w-4" /> : <Circle className="h-3 w-3" />}
      </span>
      <div className="grid min-w-0 flex-1 gap-2 border-b border-border py-3 group-last:border-b-0">
        <div className="grid gap-0.5">
          <span className="flex items-center gap-2 text-sm font-semibold">
            {title}
            <span className="sr-only">{done ? "(done)" : "(to do)"}</span>
          </span>
          <span className="text-xs text-muted-foreground">{detail}</span>
        </div>
        {children}
      </div>
    </li>
  );
}

/** A checklist for the start of a payday period: salary, plan, limits, bills before the next payday, goals. */
export function PaydayReviewScreen() {
  const workspace = useWorkspace();
  const reviewed = useLocalList(REVIEWED_PAYDAYS);
  const dismissed = useLocalList(DISMISSED_SUBSCRIPTIONS);
  const today = todayISO();
  return (
    <PageGate title="Payday review" showPeriod>
      {(data) => {
        const period = workspace.period;
        if (!period) {
          return (
            <Card>
              <p className="text-sm text-muted-foreground">Set your paydays first, then review each period here.</p>
              <Button asChild className="mt-3"><Link href="/planner">Set paydays</Link></Button>
            </Card>
          );
        }
        const forecast = paydayForecast(data, period);
        const bills = data.bills
          .flatMap((bill) => [
            ...unpaidOverdue(bill, data, period.start).map((date) => ({ bill, date, late: true })),
            ...openDueDates(bill, data, period.start, period.end).map((date) => ({ bill, date, late: date < today })),
          ])
          .sort((a, b) => a.date.localeCompare(b.date));
        const billTotal = roundMoney(bills.reduce((sum, item) => {
          const info = occurrenceInfo(item.bill, item.date, data);
          return sum + Math.max(0, info.expected - info.paid);
        }, 0));
        const goals = data.goals
          .map((goal) => ({ goal, plan: goalPlan(goal, data, today, period) }))
          .filter((item) => item.plan.state === "planned" || item.plan.state === "overdue");
        const goalsOnTrack = goals.every((item) => item.plan.state === "planned" && item.plan.onTrack);
        const limits = forecast.buckets.filter((bucket) => !bucket.missing);
        const limitsSet = limits.length > 0 && limits.every((bucket) => (bucket.limit ?? 0) > 0);
        const subscriptions = detectSubscriptions(data, today, dismissed);
        const done = reviewed.includes(period.start);
        const steps = [forecast.salary !== null, forecast.plannedTakeHome !== null, limitsSet, bills.length === 0, goals.length === 0 || goalsOnTrack];
        const doneCount = steps.filter(Boolean).length;
        return (
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
            <Card aria-labelledby="review-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle id="review-title">{formatPeriodLabel(period.start, period.end)}</SectionTitle>
                {done ? <Badge tone="positive">Reviewed</Badge> : <Badge tone="accent">{doneCount} of {steps.length} done</Badge>}
              </div>
              <ol className="mt-1">
                <Step
                  done={steps[0]}
                  title="Record your salary"
                  detail={forecast.salary !== null ? `${formatMoney(forecast.salary, data.currency)} recorded as this payday's salary.` : "Add the salary you received and mark it as payday salary."}
                >
                  {steps[0] ? null : <Button type="button" size="sm" className="justify-self-start" onClick={() => workspace.openDialog({ kind: "income" })}>Add salary</Button>}
                </Step>
                <Step
                  done={steps[1]}
                  title="Plan your take-home"
                  detail={forecast.plannedTakeHome !== null ? `${formatMoney(forecast.plannedTakeHome, data.currency)} planned for this period.` : "Set how much of this pay you'll spend, so Left to spend works."}
                >
                  {steps[1] ? null : <Button asChild size="sm" className="justify-self-start"><Link href="/budgets#plan">Set plan</Link></Button>}
                </Step>
                <Step
                  done={steps[2]}
                  title="Set your limits"
                  detail={limitsSet ? limits.map((bucket) => `${bucket.name} ${formatMoney(bucket.limit ?? 0, data.currency)}`).join(" · ") : "Give Needs, Wants and Savings a limit for this period."}
                >
                  {steps[2] ? null : <Button type="button" size="sm" className="justify-self-start" onClick={() => workspace.openDialog({ kind: "limit" })}>Set a limit</Button>}
                </Step>
                <Step
                  done={steps[3]}
                  title="Pay the bills due before the next payday"
                  detail={bills.length === 0 ? "Nothing left to pay this period." : `${bills.length} to pay, ${formatMoney(billTotal, data.currency)} in all.`}
                >
                  {bills.length > 0 ? (
                    <ul className="grid gap-1.5">
                      {bills.map(({ bill, date, late }) => {
                        const info = occurrenceInfo(bill, date, data);
                        return (
                          <li key={`${bill.id}-${date}`} className="flex items-center gap-2 text-sm">
                            <span className="grid min-w-0 flex-1">
                              <span className="flex items-center gap-2 truncate font-medium">{bill.name}{late ? <Badge tone="negative">Overdue</Badge> : null}</span>
                              <span className="text-xs text-muted-foreground">Due {formatDisplayDate(date)} · {formatMoney(Math.max(0, info.expected - info.paid), data.currency)}</span>
                            </span>
                            <Button type="button" size="sm" variant="outline" onClick={() => workspace.openDialog({ kind: "link-bill", billId: bill.id, occurrenceDate: date })}>Pay</Button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </Step>
                <Step
                  done={steps[4]}
                  title="Save toward your goals"
                  detail={goals.length === 0 ? "No goals with a target date." : goalsOnTrack ? "Every goal with a date is on track this period." : "Transfer to savings and mark it for the goal."}
                >
                  {goals.length > 0 ? (
                    <ul className="grid gap-1.5">
                      {goals.map(({ goal, plan }) => (
                        <li key={goal.id} className="flex items-center gap-2 text-sm">
                          <span className="grid min-w-0 flex-1">
                            <span className="truncate font-medium">{goal.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {plan.state === "planned"
                                ? plan.onTrack
                                  ? `On track · ${formatMoney(plan.thisPeriod, data.currency)} saved this period`
                                  : `${formatMoney(Math.max(0, plan.perPayday - plan.thisPeriod), data.currency)} more this period`
                                : plan.state === "overdue"
                                  ? `Past its date · ${formatMoney(plan.remaining, data.currency)} to go`
                                  : ""}
                            </span>
                          </span>
                          {plan.state === "planned" && plan.onTrack ? null : (
                            <Button type="button" size="sm" variant="outline" onClick={() => workspace.openDialog({ kind: "transfer" })}>Transfer</Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </Step>
              </ol>
              <div className="mt-3 flex flex-wrap gap-2">
                {done ? (
                  <Button type="button" variant="outline" onClick={() => removeFromLocalList(REVIEWED_PAYDAYS, period.start)}>Review again</Button>
                ) : (
                  <Button type="button" onClick={() => addToLocalList(REVIEWED_PAYDAYS, period.start)}>
                    <CalendarCheck aria-hidden="true" /> Mark this payday reviewed
                  </Button>
                )}
              </div>
            </Card>
            <div className="grid gap-4">
              <Card aria-labelledby="review-left-title">
                <SectionTitle id="review-left-title">This period</SectionTitle>
                <dl className="mt-3 grid gap-2 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Days to next payday</dt><dd className="amount font-medium">{Math.max(0, diffDays(period.end, today) + 1)}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Bills still to pay</dt><dd className="amount font-medium">{formatMoney(billTotal, data.currency)}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Left to spend</dt><dd className="amount font-medium">{forecast.leftToSpend === null ? "No plan yet" : formatMoney(forecast.leftToSpend, data.currency)}</dd></div>
                </dl>
              </Card>
              {subscriptions.length > 0 ? (
                <Card aria-labelledby="review-subs-title">
                  <SectionTitle id="review-subs-title">Possible subscriptions</SectionTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {subscriptions.length === 1 ? "1 repeating charge isn't a bill yet." : `${subscriptions.length} repeating charges aren't bills yet.`}
                  </p>
                  <Link href="/planner" className="mt-2 inline-flex h-10 items-center gap-1 text-sm font-medium text-primary">
                    Review in Planner <ChevronRight aria-hidden="true" className="h-4 w-4" />
                  </Link>
                </Card>
              ) : null}
            </div>
          </div>
        );
      }}
    </PageGate>
  );
}

/** Overview banner during the first days of a period that hasn't been reviewed. */
export function PaydayReviewBanner({ period }: { period: Period }) {
  const reviewed = useLocalList(REVIEWED_PAYDAYS);
  const today = todayISO();
  if (reviewed.includes(period.start) || today < period.start || today > period.end || diffDays(today, period.start) > 3) return null;
  return (
    <Link href="/review" className="flex items-center gap-3 rounded-2xl border border-primary/30 bg-primary-soft px-4 py-3 text-sm hover:opacity-95">
      <CalendarCheck aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
      <span className="grid min-w-0 flex-1">
        <span className="font-semibold text-primary">It&apos;s payday</span>
        <span className="text-xs text-muted-foreground">Review this period: salary, plan, limits, bills and goals.</span>
      </span>
      <ChevronRight aria-hidden="true" className="h-4 w-4 text-primary" />
    </Link>
  );
}
