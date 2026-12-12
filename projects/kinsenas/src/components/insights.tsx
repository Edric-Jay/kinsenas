"use client";

import { Copy, Repeat, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button, Card, IconCircle, SectionTitle } from "@/components/ui";
import { useWorkspace } from "@/components/workspace";
import { formatDisplayDate } from "@/lib/domain/dates";
import { findDuplicates } from "@/lib/domain/duplicates";
import { goalPlan } from "@/lib/domain/goals";
import { formatMoney } from "@/lib/domain/money";
import { detectSubscriptions } from "@/lib/domain/subscriptions";
import type { Period, SavingsGoal, WorkspaceData } from "@/lib/domain/types";
import { addToLocalList, DISMISSED_SUBSCRIPTIONS, NOT_DUPLICATES, useLocalList } from "@/lib/local-list";

const UNIT_LABEL = { week: "Weekly", month: "Monthly", year: "Yearly" } as const;

/** Planner card: repeating charges that are not bills yet, each one tap from becoming a bill. */
export function SubscriptionsCard({ data, today }: { data: WorkspaceData; today: string }) {
  const workspace = useWorkspace();
  const dismissed = useLocalList(DISMISSED_SUBSCRIPTIONS);
  const found = detectSubscriptions(data, today, dismissed);
  if (found.length === 0) return null;
  return (
    <Card aria-labelledby="subscriptions-title">
      <SectionTitle id="subscriptions-title">Possible subscriptions</SectionTitle>
      <p className="mt-0.5 text-xs text-muted-foreground">Charges that repeat at a steady rhythm. Add one as a bill to see it in the Planner and get reminders.</p>
      <ul className="mt-2">
        {found.map((item) => (
          <li key={item.key} className="group flex items-start gap-3">
            <IconCircle icon={Repeat} color="var(--accent)" className="mt-2" />
            <div className="grid min-w-0 flex-1 gap-1 border-b border-border py-2.5 group-last:border-b-0">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.payee}</span>
                <span className="amount shrink-0 text-sm font-medium">{formatMoney(item.amount, data.currency)}</span>
              </span>
              <span className="text-xs text-muted-foreground">
                {UNIT_LABEL[item.unit]} · {item.count} charges · next about {formatDisplayDate(item.nextDate)}
              </span>
              <span className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  size="sm"
                  onClick={() =>
                    workspace.openDialog({
                      kind: "bill",
                      draft: {
                        name: item.payee,
                        expectedAmount: item.amount,
                        firstDueDate: item.nextDate,
                        unit: item.unit,
                        accountId: item.accountId,
                        categoryId: item.categoryId,
                        bucketId: item.bucketId,
                      },
                    })
                  }
                >
                  Add as bill
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => addToLocalList(DISMISSED_SUBSCRIPTIONS, item.key)}>
                  Not a subscription
                </Button>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** One line under a savings goal: what to set aside each payday to make its date. */
export function GoalPlanLine({ goal, data, today, period }: { goal: SavingsGoal; data: WorkspaceData; today: string; period: Period | null }) {
  const plan = goalPlan(goal, data, today, period);
  if (plan.state === "done") return <Badge tone="positive" className="w-fit">Reached</Badge>;
  if (plan.state === "open") return null;
  if (plan.state === "overdue") {
    return <span className="text-xs font-medium text-negative">Past the target date · {formatMoney(plan.remaining, data.currency)} to go</span>;
  }
  const more = Math.max(0, plan.perPayday - plan.thisPeriod);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className="amount">
        Save {formatMoney(plan.perPayday, data.currency)} per payday · {plan.paydaysLeft} {plan.paydaysLeft === 1 ? "payday" : "paydays"} left
      </span>
      {plan.onTrack ? (
        <Badge tone="positive">On track</Badge>
      ) : (
        <Badge tone="warning">{formatMoney(more, data.currency)} more this payday</Badge>
      )}
    </span>
  );
}

/** Settings card: transactions that look entered twice. Delete the extra one, or mark the group as fine. */
export function DuplicatesCard({ data }: { data: WorkspaceData }) {
  const workspace = useWorkspace();
  const fine = useLocalList(NOT_DUPLICATES);
  const groups = findDuplicates(data, fine);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Opened from the Transactions hint: the card renders after the page loads, so scroll to it here.
  useEffect(() => {
    if (window.location.hash === "#duplicates") document.getElementById("duplicates")?.scrollIntoView({ block: "start" });
  }, []);
  const accountName = (id: string) => data.accounts.find((account) => account.id === id)?.name ?? "Unknown account";
  return (
    <Card aria-labelledby="duplicates-title" id="duplicates">
      <SectionTitle id="duplicates-title">Possible duplicates</SectionTitle>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Same account, type and amount, on the same day (or a day apart) with the same payee. Often from overlapping statements.
      </p>
      {groups.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No duplicates found.</p>
      ) : (
        <ul className="mt-3 grid gap-3">
          {groups.slice(0, 20).map((group) => (
            <li key={group.key} className="grid gap-2 rounded-xl border border-border p-3">
              <span className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                {group.transactions.length} entries{group.sameDay ? "" : ", a day apart"}
              </span>
              <ul className="grid gap-1.5">
                {group.transactions.map((transaction, index) => (
                  <li key={transaction.id} className="flex items-center gap-2 text-sm">
                    <span className="grid min-w-0 flex-1">
                      <span className="truncate font-medium">{transaction.payee || (transaction.type === "transfer" ? "Transfer" : "No payee")}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {formatDisplayDate(transaction.date)} · {accountName(transaction.accountId)} · {formatMoney(transaction.amount, data.currency)}
                        {index === 0 ? " · first entered" : ""}
                      </span>
                    </span>
                    {confirm === transaction.id ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        onClick={() =>
                          void workspace.deleteTransaction(transaction.id).then((result) => {
                            setConfirm(null);
                            setMessage(result.ok ? null : result.error);
                          })
                        }
                      >
                        Confirm delete
                      </Button>
                    ) : (
                      <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${transaction.payee || "this entry"} on ${formatDisplayDate(transaction.date)}`} onClick={() => setConfirm(transaction.id)}>
                        <Trash2 aria-hidden="true" /> Delete
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={() => addToLocalList(NOT_DUPLICATES, group.key)}>
                Not duplicates
              </Button>
            </li>
          ))}
        </ul>
      )}
      {message ? <p role="alert" className="mt-2 text-sm text-negative">{message}</p> : null}
    </Card>
  );
}

/** A hint on the Transactions page when the duplicate finder has something to show. */
export function DuplicatesHint({ data }: { data: WorkspaceData }) {
  const fine = useLocalList(NOT_DUPLICATES);
  const count = findDuplicates(data, fine).length;
  if (count === 0) return null;
  return (
    <Link href="/settings#duplicates" className="flex items-center gap-2 rounded-xl bg-warning-soft px-3 py-2 text-sm font-medium text-warning hover:opacity-90">
      <Copy aria-hidden="true" className="h-4 w-4" />
      {count === 1 ? "1 possible duplicate" : `${count} possible duplicates`}: review in Settings
    </Link>
  );
}
