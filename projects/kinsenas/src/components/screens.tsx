"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ArrowLeft,
  Banknote,
  CalendarClock,
  CalendarDays,
  ChevronRight,
  CreditCard,
  Download,
  Inbox,
  Landmark,
  Link2,
  Lock,
  Pencil,
  Plus,
  Receipt,
  Search,
  SlidersHorizontal,
  Smartphone,
  Target,
  Upload,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ScheduleForm } from "@/components/dialogs";
import { BucketMeter, ForecastStatus } from "@/components/finance";
import { PeriodControl } from "@/components/period-control";
import { CategoryBreakdownCard, TakeHomeCard } from "@/components/reports";
import { BillCalendar } from "@/components/bill-calendar";
import { BackupActions } from "@/components/backup";
import { InstallAppButton } from "@/components/pwa";
import { PayeeRulesCard } from "@/components/payee-rules-card";
import { RemindersCard } from "@/components/reminders-card";
import { PaydayReviewBanner } from "@/components/payday-review";
import { DuplicatesCard, DuplicatesHint, GoalPlanLine, SubscriptionsCard } from "@/components/insights";
import {
  Badge,
  Button,
  Card,
  Dot,
  EmptyState,
  Field,
  IconCircle,
  Input,
  MoneyInput,
  ProgressBar,
  SectionTitle,
  Select,
  Skeleton,
  Switch,
} from "@/components/ui";
import { useWorkspace } from "@/components/workspace";
import { figuresForBucket } from "@/lib/domain/budget";
import { paydayWorkspaceState } from "@/lib/domain/periods";
import { debtStatus, dueWithin30Days, frequencyLabel, nextUnpaid, occurrenceInfo, paymentProgress, unpaidOverdue } from "@/lib/domain/bills";
import { CSV_HEADER, toCsv, type ParsedRow } from "@/lib/domain/csv";
import { addDays, diffDays, formatDisplayDate, formatMonthYear, parseISODate, todayISO } from "@/lib/domain/dates";
import { accountBalance, accountSignedAmount, filterTransactions, groupByDay, periodCashFlow, type LedgerFilters } from "@/lib/domain/ledger";
import { formatMoney, parseMoneyInput, roundMoney } from "@/lib/domain/money";
import { SHARE_BUCKETS, paydayForecast, shareLimits } from "@/lib/domain/plan";
import { canSavePlan } from "@/lib/domain/validation";
import {
  ACCOUNT_TYPE_LABELS,
  CURRENCIES,
  CURRENCY_LOCK_REASON,
  ROLLOVER_SENTENCE,
  hasFinancialRecord,
  type AccountType,
  type CategoryKind,
  type Transaction,
  type TxType,
  type WorkspaceData,
} from "@/lib/domain/types";
import { INCOME_STYLE, TRANSFER_STYLE, styleFor, type CategoryStyle } from "@/lib/ui/category-style";
import { cn } from "@/lib/utils";

function useHydrated() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}

export function PageGate({
  title,
  action,
  showPeriod = false,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  showPeriod?: boolean;
  children: (data: WorkspaceData) => React.ReactNode;
}) {
  const { mode, data, error, retry } = useWorkspace();
  const hydrated = useHydrated();
  const waiting = !hydrated || mode === "loading" || (!data && !error);
  const ready = hydrated && data && !error;
  return (
    <section className="grid min-w-0 gap-4">
      <header className="grid min-w-0 gap-3">
        <div className="flex min-h-10 min-w-0 items-center justify-between gap-3">
          <h1 className="min-w-0 truncate text-2xl font-extrabold tracking-[-0.025em] md:text-[28px]">{title}</h1>
          {ready ? action : null}
        </div>
        {ready && showPeriod ? <PeriodControl /> : null}
      </header>
      {waiting ? (
        <div className="grid gap-3">
          <p role="status" className="sr-only">Loading {title}…</p>
          <Skeleton className="h-32 rounded-2xl" />
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-16 rounded-2xl" />
            <Skeleton className="h-16 rounded-2xl" />
            <Skeleton className="h-16 rounded-2xl" />
          </div>
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      ) : null}
      {hydrated && !data && error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-sm">Couldn&apos;t load {title}. {error}</p>
          <Button type="button" variant="outline" onClick={retry}>Retry</Button>
        </div>
      ) : null}
      {/* Content rises in once, when it replaces the skeleton. */}
      {ready ? <div className="animate-rise-in grid min-w-0 gap-4">{children(data)}</div> : null}
    </section>
  );
}

function HeaderAction({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return (
    <Button type="button" aria-label={label} className="w-10 px-0 sm:w-auto sm:px-4" onClick={onClick}>
      <Icon aria-hidden="true" />
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
}

function labelOf(items: { id: string; name: string }[], id: string | null) {
  if (!id) return "";
  return items.find((item) => item.id === id)?.name ?? "Unknown";
}

function payeeLabel(data: WorkspaceData, transaction: Transaction) {
  if (transaction.payee) return transaction.payee;
  if (transaction.type === "transfer") return `Transfer to ${labelOf(data.accounts, transaction.destinationAccountId)}`;
  return transaction.type === "income" ? "Income" : "Expense";
}

function categoryName(data: WorkspaceData, transaction: Transaction) {
  if (transaction.categoryId) return labelOf(data.categories, transaction.categoryId);
  const splits = data.splits.filter((split) => split.transactionId === transaction.id);
  if (splits.length > 1) return "Split";
  return splits[0] ? labelOf(data.categories, splits[0].categoryId) : "";
}

function rowStyle(data: WorkspaceData, transaction: Transaction): CategoryStyle {
  if (transaction.type === "transfer") return TRANSFER_STYLE;
  if (transaction.type === "income") return INCOME_STYLE;
  const splits = data.splits.filter((split) => split.transactionId === transaction.id);
  const name = transaction.categoryId ? labelOf(data.categories, transaction.categoryId) : splits[0] ? labelOf(data.categories, splits[0].categoryId) : null;
  return styleFor(name);
}

function dayHeader(date: string, today: string) {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  const { y, m, d } = parseISODate(date);
  const sameYear = y === parseISODate(today).y;
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function cashFlowAmount(transaction: Transaction, signedForAccount?: string) {
  if (signedForAccount) return accountSignedAmount(signedForAccount, transaction) ?? 0;
  if (transaction.type === "income") return transaction.amount;
  if (transaction.type === "expense") return -transaction.amount;
  return 0;
}

function LedgerRow({ data, transaction, onEdit, signedForAccount }: { data: WorkspaceData; transaction: Transaction; onEdit: (id: string) => void; signedForAccount?: string }) {
  const style = rowStyle(data, transaction);
  const payee = payeeLabel(data, transaction);
  const account = transaction.type === "transfer"
    ? `${labelOf(data.accounts, transaction.accountId)} to ${labelOf(data.accounts, transaction.destinationAccountId)}`
    : labelOf(data.accounts, transaction.accountId);
  const caption = [transaction.type === "transfer" ? "Transfer" : categoryName(data, transaction), account].filter(Boolean).join(" · ");
  let amount: string;
  let tone: string;
  if (signedForAccount) {
    const signed = accountSignedAmount(signedForAccount, transaction) ?? 0;
    amount = formatMoney(signed, data.currency, "always");
    tone = transaction.type === "transfer" ? "text-muted-foreground" : signed > 0 ? "text-positive" : "text-foreground";
  } else if (transaction.type === "income") {
    amount = formatMoney(transaction.amount, data.currency, "always");
    tone = "text-positive";
  } else if (transaction.type === "expense") {
    amount = formatMoney(-transaction.amount, data.currency, "always");
    tone = "text-foreground";
  } else {
    amount = formatMoney(transaction.amount, data.currency);
    tone = "text-muted-foreground";
  }
  return (
    <li className="group">
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-3 rounded-xl pl-1 text-left hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Edit ${payee} on ${formatDisplayDate(transaction.date)}`}
        onClick={() => onEdit(transaction.id)}
      >
        <IconCircle icon={style.icon} color={style.color} />
        <span className="flex min-h-14 min-w-0 flex-1 items-center gap-3 border-b border-border pr-1 group-last:border-b-0">
          <span className="grid min-w-0 flex-1">
            <span className="truncate text-sm font-medium">{payee}</span>
            <span className="truncate text-xs text-muted-foreground">{caption}</span>
          </span>
          <span className={cn("amount text-sm font-medium", tone)}>{amount}</span>
        </span>
      </button>
    </li>
  );
}

function LedgerList({ data, rows, onEdit, signedForAccount }: { data: WorkspaceData; rows: Transaction[]; onEdit: (id: string) => void; signedForAccount?: string }) {
  const today = todayISO();
  const groups = groupByDay(rows);
  return (
    <div className="grid min-w-0 gap-4">
      {groups.map((group) => {
        const net = roundMoney(group.items.reduce((sum, transaction) => sum + cashFlowAmount(transaction, signedForAccount), 0));
        return (
          <section key={group.date} className="min-w-0" aria-label={dayHeader(group.date, today)}>
            <div className="flex items-baseline justify-between gap-3 px-1 pb-1">
              <h3 className="text-xs font-medium text-muted-foreground">{dayHeader(group.date, today)}</h3>
              <span className="amount text-xs text-muted-foreground">{formatMoney(net, data.currency, net === 0 ? "auto" : "always")}</span>
            </div>
            <ul>
              {group.items.map((transaction) => (
                <LedgerRow key={transaction.id} data={data} transaction={transaction} onEdit={onEdit} signedForAccount={signedForAccount} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function StatTile({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <Card className="flex items-center justify-between gap-3 py-3 sm:grid sm:items-start sm:gap-1.5 md:py-4">
      <h2 className="text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase">{label}</h2>
      <p className={cn("amount truncate text-lg font-bold md:text-xl", tone)}>{value}</p>
    </Card>
  );
}

function sortNewest(rows: Transaction[]) {
  return [...rows].sort((a, b) => (a.date === b.date ? (a.createdAt < b.createdAt ? 1 : -1) : a.date < b.date ? 1 : -1));
}

export function OverviewScreen() {
  const workspace = useWorkspace();
  return (
    <PageGate
      title="Overview"
      showPeriod
      action={<HeaderAction icon={Plus} label="Add transaction" onClick={() => workspace.openDialog({ kind: "expense" })} />}
    >
      {(data) => {
        if (!workspace.period) {
          const state = paydayWorkspaceState(data.paydays, todayISO());
          const when = state.kind === "ready" ? null : formatMonthYear(state.year, state.month);
          return (
            <Card>
              <EmptyState
                icon={CalendarDays}
                text={state.kind === "set-next" ? `${when} needs a payday` : `Set a payday for ${when}`}
                action={state.kind === "ready" ? undefined : (
                  <Button type="button" onClick={() => workspace.openDialog({ kind: "schedule", year: state.year, month: state.month })}>
                    <CalendarDays aria-hidden="true" />
                    {state.kind === "set-next" ? `Set ${when} payday` : `Add ${when} payday`}
                  </Button>
                )}
              />
            </Card>
          );
        }
        const period = workspace.period;
        const rows = data.transactions.filter((transaction) => transaction.date >= period.start && transaction.date <= period.end);
        const flow = periodCashFlow(rows);
        const forecast = paydayForecast(data, period);
        const shareNames = SHARE_BUCKETS.map((share) => share.name.toLowerCase());
        const otherBuckets = data.buckets
          .filter((bucket) => !shareNames.includes(bucket.name.toLowerCase()))
          .map((bucket) => ({ bucket, figures: figuresForBucket(data, data.paydays, bucket.id, period) }))
          .filter(({ bucket, figures }) => !bucket.archived || figures.spent !== 0);
        const recent = sortNewest(rows).slice(0, 5);
        return (
          <div className="grid min-w-0 gap-4">
            <PaydayReviewBanner period={period} />
            <section aria-label="Left to spend" className="hero-surface min-w-0 rounded-[24px] p-5 shadow-pop md:p-7">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-semibold text-white/80">Left to spend</p>
                {(() => {
                  const daysLeft = diffDays(period.end, todayISO()) + 1;
                  if (daysLeft < 1) return null;
                  return (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-2.5 py-1 text-xs font-semibold text-white/90 ring-1 ring-white/15">
                      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-highlight" />
                      {daysLeft === 1 ? "Last day of this payday" : `${daysLeft} days to the next payday`}
                    </span>
                  );
                })()}
              </div>
              {forecast.plannedTakeHome !== null && forecast.leftToSpend !== null ? (
                <>
                  <p className="amount mt-2 truncate text-[38px] leading-none font-extrabold tracking-[-0.03em] md:text-5xl">
                    {formatMoney(forecast.leftToSpend, data.currency)}
                  </p>
                  {(() => {
                    const planned = forecast.plannedTakeHome;
                    const used = planned > 0 ? Math.min(100, Math.max(0, ((planned - forecast.leftToSpend) / planned) * 100)) : 0;
                    return (
                      <div className="mt-5 grid gap-2">
                        <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-white/15">
                          <div className="progress-fill h-full rounded-full bg-highlight" style={{ width: `${forecast.leftToSpend < 0 ? 100 : used}%` }} />
                        </div>
                        <p className="amount flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-white/75">
                          <span>{formatMoney(planned, data.currency)} planned take-home</span>
                          {forecast.leftToSpend < 0 ? (
                            <span className="rounded-full bg-white px-2 py-0.5 font-semibold text-negative">Over plan</span>
                          ) : (
                            <span>{Math.round(used)}% used</span>
                          )}
                        </p>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-2xl font-extrabold tracking-[-0.02em] md:text-3xl">No plan yet</p>
                  <Button asChild className="bg-white text-[#1e1b4b] shadow-none hover:bg-white/90"><Link href="/budgets#plan">Set plan</Link></Button>
                </div>
              )}
            </section>
            <div className="grid gap-3 sm:grid-cols-3">
              <StatTile label="Income" value={formatMoney(flow.income, data.currency, flow.income === 0 ? "auto" : "always")} tone={flow.income > 0 ? "text-positive" : undefined} />
              <StatTile label="Expenses" value={formatMoney(-flow.expenses, data.currency, flow.expenses === 0 ? "auto" : "always")} />
              <StatTile label="Net cash flow" value={formatMoney(flow.net, data.currency, flow.net === 0 ? "auto" : "always")} tone={flow.net < 0 ? "text-negative" : flow.net > 0 ? "text-positive" : undefined} />
            </div>
            <div className="grid min-w-0 gap-4 lg:grid-cols-2 lg:items-start">
              <div className="grid min-w-0 gap-4">
                <PaydayForecastCard data={data} forecast={forecast} />
                <TakeHomeCard data={data} period={period} titleId="overview-take-home" />
              </div>
              <div className="grid min-w-0 gap-4">
                {otherBuckets.length > 0 ? (
                  <Card aria-labelledby="other-budgets-title">
                    <SectionTitle id="other-budgets-title">Other budgets</SectionTitle>
                    <ul className="mt-4 grid gap-4">
                      {otherBuckets.map(({ bucket, figures }) => (
                        <li key={bucket.id}>
                          <BucketMeter name={bucket.name} spent={figures.spent} limit={figures.limit} incoming={figures.incoming} remaining={figures.remaining} currency={data.currency} />
                        </li>
                      ))}
                    </ul>
                  </Card>
                ) : null}
                <Card aria-labelledby="recent-title">
                  <div className="flex items-center justify-between gap-2">
                    <SectionTitle id="recent-title">Recent transactions</SectionTitle>
                    <Link className="inline-flex h-10 items-center gap-1 rounded-xl px-2 text-sm font-medium text-primary hover:bg-primary-soft" href={`/transactions?from=${period.start}&through=${period.end}`}>
                      View all <ChevronRight aria-hidden="true" className="h-4 w-4" />
                    </Link>
                  </div>
                  {recent.length === 0 ? (
                    <EmptyState icon={Receipt} text="No transactions in this period" action={<Button type="button" onClick={() => workspace.openDialog({ kind: "expense" })}><Plus aria-hidden="true" /> Add transaction</Button>} />
                  ) : (
                    <div className="mt-2">
                      <LedgerList data={data} rows={recent} onEdit={(id) => workspace.openDialog({ kind: "transaction", id })} />
                    </div>
                  )}
                </Card>
              </div>
            </div>
          </div>
        );
      }}
    </PageGate>
  );
}

function PaydayForecastCard({ data, forecast }: { data: WorkspaceData; forecast: ReturnType<typeof paydayForecast> }) {
  if (!forecast.visible) return null;
  const facts = [
    `Payday salary: ${forecast.salary === null ? "No payday salary linked" : formatMoney(forecast.salary, data.currency)}.`,
    `Planned take-home: ${forecast.plannedTakeHome === null ? "No plan yet" : formatMoney(forecast.plannedTakeHome, data.currency)}.`,
    ...forecast.buckets.map((bucket) =>
      bucket.missing || bucket.spent === null || bucket.limit === null || bucket.remaining === null
        ? `${bucket.name} is missing.`
        : `${bucket.name}: spent ${formatMoney(bucket.spent, data.currency)}, limit ${formatMoney(bucket.limit, data.currency)}, remaining ${formatMoney(bucket.remaining, data.currency)}.`,
    ),
    `Left to spend: ${forecast.leftToSpend === null ? "No plan yet" : formatMoney(forecast.leftToSpend, data.currency)}.`,
  ];
  return (
    <Card aria-labelledby="payday-forecast-title" aria-describedby="payday-forecast-facts">
      <ForecastStatus line={forecast.line} titleId="payday-forecast-title" />
      <p id="payday-forecast-facts" className="sr-only">{facts.join(" ")}</p>
      <dl className="mt-4 grid gap-2 rounded-xl bg-surface-muted p-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">Payday salary</dt>
          <dd className={cn("amount truncate font-medium", forecast.salary === null && "font-normal text-muted-foreground")}>
            {forecast.salary === null ? "No payday salary linked" : formatMoney(forecast.salary, data.currency)}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">Planned take-home</dt>
          <dd className={cn("amount truncate font-medium", forecast.plannedTakeHome === null && "font-normal text-muted-foreground")}>
            {forecast.plannedTakeHome === null ? "No plan yet" : formatMoney(forecast.plannedTakeHome, data.currency)}
          </dd>
        </div>
      </dl>
      <div className="mt-4 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Budgets</h3>
        <Link className="inline-flex h-10 items-center gap-1 rounded-xl px-2 text-sm font-medium text-primary hover:bg-primary-soft" href="/budgets">
          View budgets <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </Link>
      </div>
      <ul className="mt-2 grid gap-4">
        {forecast.buckets.map((bucket) => {
          if (bucket.missing || bucket.spent === null || bucket.limit === null || bucket.remaining === null) {
            const style = styleFor(bucket.name);
            return (
              <li key={bucket.name} className="flex items-center gap-3">
                <IconCircle icon={style.icon} color={style.color} />
                <span className="flex-1 text-sm font-medium">{bucket.name}</span>
                <span className="text-xs text-muted-foreground">Not set up</span>
              </li>
            );
          }
          return (
            <li key={bucket.name}>
              <BucketMeter name={bucket.name} spent={bucket.spent} limit={bucket.limit} incoming={bucket.incoming ?? 0} remaining={bucket.remaining} currency={data.currency} />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const TYPE_OPTIONS: { value: TxType | ""; label: string }[] = [
  { value: "", label: "All" },
  { value: "income", label: "Income" },
  { value: "expense", label: "Expense" },
  { value: "transfer", label: "Transfer" },
];

export function TransactionsScreen() {
  const workspace = useWorkspace();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filters: LedgerFilters = {
    query: params.get("q") ?? "",
    from: params.get("from"),
    through: params.get("through"),
    accountId: params.get("account"),
    type: params.get("type") === "income" || params.get("type") === "expense" || params.get("type") === "transfer" ? params.get("type") as TxType : null,
    categoryId: params.get("category"),
    bucketId: params.get("bucket"),
  };

  function replace(next: URLSearchParams) {
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  }
  function update(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    replace(next);
  }
  function clearFilters() {
    const next = new URLSearchParams(params.toString());
    for (const key of ["q", "from", "through", "account", "type", "category", "bucket"]) next.delete(key);
    replace(next);
  }

  return (
    <PageGate
      title="Transactions"
      action={<HeaderAction icon={Plus} label="Add transaction" onClick={() => workspace.openDialog({ kind: "expense" })} />}
    >
      {(data) => {
        const rows = filterTransactions(data, filters);
        const chips = [
          filters.from ? { key: "from", label: `From ${formatDisplayDate(filters.from)}` } : null,
          filters.through ? { key: "through", label: `To ${formatDisplayDate(filters.through)}` } : null,
          filters.accountId ? { key: "account", label: labelOf(data.accounts, filters.accountId) } : null,
          filters.categoryId ? { key: "category", label: labelOf(data.categories, filters.categoryId) } : null,
          filters.bucketId ? { key: "bucket", label: labelOf(data.buckets, filters.bucketId) } : null,
        ].filter((chip): chip is { key: string; label: string } => Boolean(chip));
        const filtered = chips.length > 0 || filters.type !== null || filters.query !== "";
        return (
          <>
            <div className="grid gap-3">
              <DuplicatesHint data={data} />
              <div className="flex min-w-0 gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input id="ledger-search" aria-label="Search payee, note, category or amount" placeholder="Search payee, category or amount" className="pl-9" value={filters.query} onChange={(event) => update("q", event.target.value)} />
                </div>
                <Button
                  type="button"
                  variant={filtersOpen ? "soft" : "outline"}
                  size="icon"
                  className="h-11 w-11"
                  aria-label="Filters"
                  aria-expanded={filtersOpen}
                  aria-controls="ledger-filters"
                  onClick={() => setFiltersOpen(!filtersOpen)}
                >
                  <SlidersHorizontal aria-hidden="true" />
                </Button>
                <Button type="button" variant="outline" size="icon" className="hidden h-11 w-11 sm:inline-flex" aria-label="Import CSV" title="Import CSV" onClick={() => workspace.openDialog({ kind: "import" })}><Upload aria-hidden="true" /></Button>
                <Button type="button" variant="outline" size="icon" className="hidden h-11 w-11 sm:inline-flex" aria-label="Export CSV" title="Export CSV" onClick={() => downloadCsv(data, rows)}><Download aria-hidden="true" /></Button>
              </div>
              <div role="group" aria-label="Type" className="grid h-10 grid-cols-4 rounded-xl bg-surface-muted p-1">
                {TYPE_OPTIONS.map((option) => {
                  const active = (filters.type ?? "") === option.value;
                  return (
                    <button
                      key={option.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => update("type", option.value)}
                      className={cn(
                        "min-w-0 truncate rounded-lg text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active ? "bg-surface font-medium text-foreground shadow-sm" : "text-muted-foreground",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              {filtersOpen ? (
                <Card id="ledger-filters" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="From" htmlFor="filter-from"><Input id="filter-from" type="date" value={filters.from ?? ""} onChange={(event) => update("from", event.target.value)} /></Field>
                  <Field label="To" htmlFor="filter-through"><Input id="filter-through" type="date" value={filters.through ?? ""} onChange={(event) => update("through", event.target.value)} /></Field>
                  <Field label="Account" htmlFor="filter-account">
                    <Select id="filter-account" value={filters.accountId ?? ""} onChange={(event) => update("account", event.target.value)}>
                      <option value="">All accounts</option>
                      {data.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}{account.archived ? " (archived)" : ""}</option>)}
                    </Select>
                  </Field>
                  <Field label="Category" htmlFor="filter-category">
                    <Select id="filter-category" value={filters.categoryId ?? ""} onChange={(event) => update("category", event.target.value)}>
                      <option value="">All categories</option>
                      {(["income", "expense"] as const).map((kind) => (
                        <optgroup key={kind} label={kind === "income" ? "Income" : "Expense"}>
                          {data.categories.filter((category) => category.kind === kind).map((category) => <option key={category.id} value={category.id}>{category.name}{category.archived ? " (archived)" : ""}</option>)}
                        </optgroup>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Budget bucket" htmlFor="filter-bucket">
                    <Select id="filter-bucket" value={filters.bucketId ?? ""} onChange={(event) => update("bucket", event.target.value)}>
                      <option value="">All budget buckets</option>
                      {data.buckets.map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.name}{bucket.archived ? " (archived)" : ""}</option>)}
                    </Select>
                  </Field>
                  <div className="flex items-end gap-2 sm:hidden">
                    <Button type="button" variant="outline" className="flex-1" onClick={() => workspace.openDialog({ kind: "import" })}><Upload aria-hidden="true" /> Import CSV</Button>
                    <Button type="button" variant="outline" className="flex-1" onClick={() => downloadCsv(data, rows)}><Download aria-hidden="true" /> Export CSV</Button>
                  </div>
                </Card>
              ) : null}
              {chips.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {chips.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      className="inline-flex h-10 max-w-full items-center gap-1.5 rounded-full bg-primary-soft px-3 text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`Remove ${chip.label} filter`}
                      onClick={() => update(chip.key, "")}
                    >
                      <span className="truncate">{chip.label}</span>
                      <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  ))}
                  <Button type="button" variant="ghost" onClick={clearFilters}>Clear all</Button>
                </div>
              ) : null}
            </div>
            <Card className="px-3 md:px-4">
              {rows.length === 0 ? (
                filtered ? (
                  <EmptyState icon={Search} text="No matching transactions" action={<Button type="button" variant="outline" onClick={clearFilters}>Clear all</Button>} />
                ) : (
                  <EmptyState icon={Receipt} text="No transactions in this period" action={<Button type="button" onClick={() => workspace.openDialog({ kind: "expense" })}><Plus aria-hidden="true" /> Add transaction</Button>} />
                )
              ) : (
                <LedgerList data={data} rows={rows} onEdit={(id) => workspace.openDialog({ kind: "transaction", id })} />
              )}
            </Card>
          </>
        );
      }}
    </PageGate>
  );
}

function downloadCsv(data: WorkspaceData, rows: Transaction[]) {
  const parsed: ParsedRow[] = [];
  for (const transaction of rows) {
    const splits = data.splits.filter((split) => split.transactionId === transaction.id);
    if (transaction.type === "expense" && splits.length > 0) {
      for (const split of splits) {
        parsed.push({
          date: transaction.date,
          type: "expense",
          amount: split.amount,
          account: labelOf(data.accounts, transaction.accountId),
          destinationAccount: null,
          category: labelOf(data.categories, split.categoryId),
          budgetBucket: labelOf(data.buckets, split.bucketId),
          payee: transaction.payee,
          note: transaction.note,
        });
      }
    } else {
      parsed.push({
        date: transaction.date,
        type: transaction.type,
        amount: transaction.amount,
        account: labelOf(data.accounts, transaction.accountId),
        destinationAccount: transaction.destinationAccountId ? labelOf(data.accounts, transaction.destinationAccountId) : null,
        category: transaction.categoryId ? labelOf(data.categories, transaction.categoryId) : null,
        budgetBucket: transaction.bucketId ? labelOf(data.buckets, transaction.bucketId) : null,
        payee: transaction.payee,
        note: transaction.note,
      });
    }
  }
  const blob = new Blob([toCsv(parsed)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "kinsenas-ledger.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function BudgetsScreen() {
  const workspace = useWorkspace();
  return (
    <PageGate
      title="Budgets"
      showPeriod
      action={workspace.period ? <HeaderAction icon={Pencil} label="Edit plan" onClick={() => document.getElementById("plan-take")?.focus()} /> : undefined}
    >
      {(data) => {
        if (!workspace.period) {
          return (
            <Card>
              <EmptyState icon={CalendarDays} text="Set this month's payday first" action={<Button type="button" onClick={() => workspace.openDialog({ kind: "schedule" })}><CalendarDays aria-hidden="true" /> Edit paydays</Button>} />
            </Card>
          );
        }
        const period = workspace.period;
        const active = data.buckets.filter((bucket) => !bucket.archived);
        return (
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
            <section aria-labelledby="buckets-title" className="grid min-w-0 gap-3">
              <div>
                <SectionTitle id="buckets-title">Buckets</SectionTitle>
                <p className="mt-0.5 text-xs text-muted-foreground">{ROLLOVER_SENTENCE}</p>
              </div>
              {active.length === 0 ? (
                <Card><EmptyState icon={Target} text="No budget buckets yet" /></Card>
              ) : (
                active.map((bucket) => <BucketCard key={`${bucket.id}-${period.start}`} data={data} bucketId={bucket.id} />)
              )}
              <CategoryBreakdownCard data={data} period={period} />
            </section>
            <PlanForm key={period.start} />
          </div>
        );
      }}
    </PageGate>
  );
}

function BucketCard({ data, bucketId }: { data: WorkspaceData; bucketId: string }) {
  const workspace = useWorkspace();
  const bucket = data.buckets.find((item) => item.id === bucketId);
  const period = workspace.period;
  const figures = bucket && period ? figuresForBucket(data, data.paydays, bucketId, period) : null;
  const [limit, setLimit] = useState(figures ? String(figures.limit) : "0");
  const [rollover, setRollover] = useState(figures?.rolloverOn ?? false);
  const [message, setMessage] = useState<string | null>(null);
  if (!bucket || !period || !figures) return null;
  const parsed = parseMoneyInput(limit, true);
  const inputId = `limit-${bucket.id}`;
  return (
    <Card aria-label={bucket.name}>
      <BucketMeter name={bucket.name} spent={figures.spent} limit={figures.limit} incoming={figures.incoming} remaining={figures.remaining} currency={data.currency} />
      <div className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={inputId} className="text-sm font-medium">Limit</label>
          <MoneyInput id={inputId} currency={data.currency} aria-describedby={`${inputId}-desc`} value={limit} onChange={(event) => setLimit(event.target.value)} />
          <span id={`${inputId}-desc`} className="sr-only">Limit for {bucket.name} this payday period</span>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11"
          disabled={parsed === null || parsed < 0}
          onClick={() => void workspace.saveBucketPeriod({ bucketId, periodStart: period.start, limitAmount: parsed ?? 0, rolloverEnabled: rollover }).then((result) => setMessage(result.ok ? null : result.error))}
        >
          Save limit
        </Button>
      </div>
      <div className="mt-2">
        <Switch
          checked={rollover}
          onCheckedChange={(checked) => {
            setRollover(checked);
            void workspace.saveBucketPeriod({ bucketId, periodStart: period.start, limitAmount: figures.limit, rolloverEnabled: checked });
          }}
          label={`Roll over ${bucket.name}`}
        />
      </div>
      {message ? <p role="alert" className="mt-2 text-sm text-negative">{message}</p> : null}
    </Card>
  );
}

function PlanForm() {
  const workspace = useWorkspace();
  const data = workspace.data;
  const period = workspace.period;
  const existing = data?.plans.find((plan) => plan.periodStart === period?.start);
  const [takeHome, setTakeHome] = useState(existing ? String(existing.plannedTakeHome) : "");
  const [message, setMessage] = useState<string | null>(null);
  if (!data || !period) return null;
  const planned = parseMoneyInput(takeHome, true);
  const ready = planned !== null && canSavePlan(planned);
  const limits = (planned !== null ? shareLimits(planned) : null) ?? SHARE_BUCKETS.map((share) => ({ name: share.name, amount: 0 }));
  return (
    <Card id="plan" aria-labelledby="plan-title" className="lg:sticky lg:top-20">
      <SectionTitle id="plan-title">Payday plan</SectionTitle>
      <p className="mt-0.5 text-xs text-muted-foreground">Split take-home 50 / 30 / 20.</p>
      <div className="mt-4 grid gap-4">
        <div className="grid gap-1.5">
          <label htmlFor="plan-take" className="text-sm font-medium">Take-home</label>
          <MoneyInput id="plan-take" currency={data.currency} aria-describedby="plan-take-desc" value={takeHome} onChange={(event) => setTakeHome(event.target.value)} />
          <span id="plan-take-desc" className="sr-only">Planned take-home for this payday period</span>
        </div>
        <ul className="grid gap-1">
          {limits.map((share) => {
            const style = styleFor(share.name);
            return (
              <li key={share.name} className="flex min-h-10 items-center gap-3 text-sm">
                <Dot color={style.color} />
                <span className="flex-1">{share.name} {share.name === "Needs" ? "50%" : share.name === "Wants" ? "30%" : "20%"}</span>
                <span className={cn("amount font-medium", planned === null || planned <= 0 ? "text-muted-foreground" : undefined)}>{formatMoney(share.amount, data.currency)}</span>
              </li>
            );
          })}
        </ul>
        {message ? <p role="alert" className="text-sm text-negative">{message}</p> : null}
        <Button type="button" disabled={!ready} onClick={() => void workspace.savePlan({ periodStart: period.start, plannedTakeHome: planned ?? 0 }).then((result) => setMessage(result.ok ? null : result.error))}>Save plan</Button>
      </div>
    </Card>
  );
}

export function PlannerScreen() {
  const workspace = useWorkspace();
  const today = todayISO();
  const [view, setView] = useState<"list" | "calendar">("list");
  return (
    <PageGate
      title="Planner"
      showPeriod
      action={<HeaderAction icon={Plus} label="Add bill" onClick={() => workspace.openDialog({ kind: "bill" })} />}
    >
      {(data) => {
        const upcoming = data.bills.flatMap((bill) => dueWithin30Days(bill, data, today).map((date) => ({ bill, date, overdue: false })));
        const overdue = data.bills.flatMap((bill) => unpaidOverdue(bill, data, today).map((date) => ({ bill, date, overdue: true })));
        const bills = [...overdue, ...upcoming];
        return (
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
            <div className="grid min-w-0 gap-4">
              <Card aria-labelledby="bills-title">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SectionTitle id="bills-title">Bills</SectionTitle>
                  <div role="group" aria-label="Bills view" className="inline-flex rounded-xl bg-surface-muted p-1">
                    {(["list", "calendar"] as const).map((value) => (
                      <Button key={value} type="button" size="sm" variant={view === value ? "default" : "ghost"} aria-pressed={view === value} onClick={() => setView(value)}>
                        {value === "list" ? "List" : "Calendar"}
                      </Button>
                    ))}
                  </div>
                </div>
                {view === "calendar" ? <BillCalendar data={data} today={today} /> : <>
                <p className="amount mt-0.5 text-xs text-muted-foreground">Due {formatDisplayDate(today)} – {formatDisplayDate(addDays(today, 30))}</p>
                {bills.length === 0 ? (
                  <EmptyState icon={CalendarClock} text="No bills due" action={<Button type="button" onClick={() => workspace.openDialog({ kind: "bill" })}><Plus aria-hidden="true" /> Add bill</Button>} />
                ) : (
                  <ul className="mt-2">
                    {bills.map(({ bill, date, overdue: late }) => {
                      const info = occurrenceInfo(bill, date, data);
                      return (
                      <li key={`${bill.id}-${late ? "over" : "due"}-${date}`} className="group flex items-center gap-3">
                        <IconCircle icon={CalendarDays} color={late ? "var(--negative)" : "var(--accent)"} />
                        <div className="flex min-h-14 min-w-0 flex-1 items-center gap-2 border-b border-border group-last:border-b-0">
                          <div className="grid min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-sm font-medium">{bill.name}</span>
                              {late ? <Badge tone="negative">Overdue</Badge> : null}
                              {info.state === "partly" ? <Badge tone="warning">Partly paid</Badge> : null}
                            </span>
                            <span className="text-xs text-muted-foreground">{frequencyLabel(bill)} · {paymentProgress(bill, data)} · Due {formatDisplayDate(date)}</span>
                          </div>
                          <span className="amount text-right text-sm font-medium">
                            {info.state === "partly" ? `${formatMoney(info.paid, data.currency)} of ${formatMoney(info.expected, data.currency)} paid` : formatMoney(bill.expectedAmount, data.currency)}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Pay or skip ${bill.name}, ${formatDisplayDate(date)}`}
                            title="Pay or skip"
                            onClick={() => workspace.openDialog({ kind: "link-bill", billId: bill.id, occurrenceDate: date })}
                          >
                            <Link2 aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                      );
                    })}
                  </ul>
                )}
                </>}
              </Card>
              <SubscriptionsCard data={data} today={today} />
              {data.bills.length > 0 ? (
                <Card aria-labelledby="all-bills-title">
                  <SectionTitle id="all-bills-title">All bills</SectionTitle>
                  <ul className="mt-2">
                    {[...data.bills].sort((a, b) => a.name.localeCompare(b.name)).map((bill) => {
                      const next = nextUnpaid(bill, data, today);
                      const debt = debtStatus(bill, data);
                      return (
                        <li key={bill.id} className="group flex items-start gap-3">
                          <IconCircle icon={CalendarClock} color="var(--accent)" className="mt-2" />
                          <div className="flex min-h-14 min-w-0 flex-1 items-start gap-1 border-b border-border py-2.5 group-last:border-b-0">
                            <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
                              <span className="flex min-w-0 items-baseline gap-2">
                                <span className="flex min-w-0 flex-1 items-center gap-2">
                                  <span className="truncate text-sm font-medium">{bill.name}</span>
                                  {debt?.paidOff ? <Badge tone="positive">Paid off</Badge> : null}
                                </span>
                                <span className="amount shrink-0 text-sm font-medium">{formatMoney(bill.expectedAmount, data.currency)}</span>
                              </span>
                              <span className="min-w-0 text-xs text-muted-foreground">{frequencyLabel(bill)} · {paymentProgress(bill, data)}</span>
                              {debt ? (
                                <span className="mt-1 grid min-w-0 grid-cols-1 gap-1">
                                  <ProgressBar percent={debt.progress * 100} color={debt.paidOff ? "var(--positive)" : "var(--accent)"} />
                                  <span className="min-w-0 text-xs tabular-nums text-muted-foreground">
                                    {debt.paidOff
                                      ? `Paid off · ${formatMoney(debt.paid, data.currency)} repaid`
                                      : `Remaining: ${formatMoney(debt.remaining, data.currency)} · about ${debt.paymentsLeft} ${debt.paymentsLeft === 1 ? "payment" : "payments"} left`}
                                  </span>
                                </span>
                              ) : null}
                              {debt?.paidOff ? null : <span className="min-w-0 text-xs text-muted-foreground">{next ? `Next unpaid: ${formatDisplayDate(next)}` : "Ended"}</span>}
                            </div>
                            <Button type="button" variant="ghost" size="icon" className="-mt-1.5 shrink-0" aria-label={`Edit ${bill.name}`} title="Edit" onClick={() => workspace.openDialog({ kind: "bill", id: bill.id })}>
                              <Pencil aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              ) : null}
              <Card aria-labelledby="goals-title">
                <div className="flex items-center justify-between gap-2">
                  <SectionTitle id="goals-title">Savings goals</SectionTitle>
                  <Button type="button" variant="ghost" aria-label="Add savings goal" className="text-primary" onClick={() => workspace.openDialog({ kind: "goal" })}>
                    <Plus aria-hidden="true" /> Add goal
                  </Button>
                </div>
                {data.goals.length === 0 ? (
                  <EmptyState icon={Target} text="No savings goals yet" />
                ) : (
                  <ul className="mt-3 grid gap-3">
                    {data.goals.map((goal) => {
                      const progress = goal.targetAmount > 0 ? goal.savedAmount / goal.targetAmount : 0;
                      return (
                        <li key={goal.id}>
                          <button
                            type="button"
                            className="grid w-full gap-2 rounded-xl border border-border p-3 text-left hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={`Edit ${goal.name}, ${formatMoney(goal.savedAmount, data.currency)} of ${formatMoney(goal.targetAmount, data.currency)}, ${Math.round(progress * 100)} percent`}
                            onClick={() => workspace.openDialog({ kind: "goal", id: goal.id })}
                          >
                            <span className="flex items-center gap-3">
                              <IconCircle icon={Target} color="var(--cat-green)" />
                              <span className="min-w-0 flex-1 truncate text-sm font-medium">{goal.name}</span>
                              <span className="amount text-xs text-muted-foreground">{Math.round(progress * 100)}%</span>
                            </span>
                            <ProgressBar percent={progress * 100} color="var(--cat-green)" />
                            <span className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
                              <span className="amount">{formatMoney(goal.savedAmount, data.currency)} of {formatMoney(goal.targetAmount, data.currency)}</span>
                              {goal.targetDate ? <span>By {formatDisplayDate(goal.targetDate)}</span> : null}
                            </span>
                            <GoalPlanLine goal={goal} data={data} today={today} period={workspace.period} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            </div>
            <div className="grid min-w-0 gap-4">
              {workspace.period ? <TakeHomeCard data={data} period={workspace.period} titleId="planner-take-home" /> : null}
              <Card aria-labelledby="schedule">
                <SectionTitle id="schedule">Paydays</SectionTitle>
                <div className="mt-3"><ScheduleForm /></div>
              </Card>
            </div>
          </div>
        );
      }}
    </PageGate>
  );
}

const ACCOUNT_ICONS: Record<AccountType, LucideIcon> = {
  debit: CreditCard,
  credit: CreditCard,
  ewallet: Smartphone,
  cash: Banknote,
  other: Landmark,
};

function AccountRow({ data, account, today }: { data: WorkspaceData; account: WorkspaceData["accounts"][number]; today: string }) {
  const workspace = useWorkspace();
  const balance = accountBalance(account, data.transactions, today);
  return (
    <li className="group flex items-center gap-3">
      <IconCircle icon={ACCOUNT_ICONS[account.type]} color={account.archived ? "var(--muted-foreground)" : "var(--accent)"} />
      <div className="flex min-h-14 min-w-0 flex-1 items-center gap-2 border-b border-border group-last:border-b-0">
        <Link href={`/accounts/detail?id=${encodeURIComponent(account.id)}`} className="grid min-w-0 flex-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="truncate text-sm font-medium">{account.name}</span>
          <span className="text-xs text-muted-foreground">{account.archived ? "Archived" : ACCOUNT_TYPE_LABELS[account.type]}</span>
        </Link>
        <span className={cn("amount text-sm font-medium", balance < 0 && "text-negative")}>{formatMoney(balance, data.currency)}</span>
        {account.archived ? null : (
          <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label={`Archive ${account.name}`} title="Archive" onClick={() => void workspace.archiveAccount(account.id)}>
            <Archive aria-hidden="true" />
          </Button>
        )}
      </div>
    </li>
  );
}

export function AccountsScreen() {
  const workspace = useWorkspace();
  const today = todayISO();
  return (
    <PageGate title="Accounts" action={<HeaderAction icon={Plus} label="Add account" onClick={() => workspace.openDialog({ kind: "account" })} />}>
      {(data) => {
        const active = data.accounts.filter((account) => !account.archived);
        const archived = data.accounts.filter((account) => account.archived);
        const total = roundMoney(active.reduce((sum, account) => sum + accountBalance(account, data.transactions, today), 0));
        if (data.accounts.length === 0) {
          return (
            <Card>
              <EmptyState icon={Wallet} text="No accounts yet" action={<Button type="button" onClick={() => workspace.openDialog({ kind: "account" })}><Plus aria-hidden="true" /> Add account</Button>} />
            </Card>
          );
        }
        return (
          <>
            <Card className="md:p-6">
              <p className="text-sm text-muted-foreground">Total balance</p>
              <p className={cn("amount mt-1 truncate text-[32px] leading-tight font-semibold md:text-4xl", total < 0 && "text-negative")}>{formatMoney(total, data.currency)}</p>
              <p className="mt-1 text-xs text-muted-foreground">{active.length} active {active.length === 1 ? "account" : "accounts"}</p>
            </Card>
            <Card aria-labelledby="accounts-title" className="px-3 md:px-4">
              <SectionTitle id="accounts-title" className="px-1">Accounts</SectionTitle>
              {active.length === 0 ? <p className="mt-2 px-1 text-sm text-muted-foreground">No active accounts</p> : (
                <ul className="mt-2">{active.map((account) => <AccountRow key={account.id} data={data} account={account} today={today} />)}</ul>
              )}
            </Card>
            {archived.length > 0 ? (
              <details className="group/archived rounded-2xl border border-border bg-surface px-3 md:px-4">
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-1 text-sm font-medium">
                  Archived ({archived.length})
                  <ChevronRight aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform duration-150 group-open/archived:rotate-90" />
                </summary>
                <ul className="pb-2">{archived.map((account) => <AccountRow key={account.id} data={data} account={account} today={today} />)}</ul>
              </details>
            ) : null}
          </>
        );
      }}
    </PageGate>
  );
}

export function AccountDetailScreen() {
  const accountId = useSearchParams().get("id");
  const workspace = useWorkspace();
  const today = todayISO();
  return (
    <PageGate
      title="Account"
      action={<Button asChild variant="ghost"><Link href="/accounts"><ArrowLeft aria-hidden="true" /> Accounts</Link></Button>}
    >
      {(data) => {
        const account = data.accounts.find((item) => item.id === accountId);
        if (!account) return <Card><EmptyState icon={Wallet} text="Account not found" /></Card>;
        const rows = data.transactions.filter((transaction) => transaction.accountId === account.id || transaction.destinationAccountId === account.id);
        const balance = accountBalance(account, data.transactions, today);
        return (
          <>
            <Card className="md:p-6">
              <div className="flex items-center gap-3">
                <IconCircle icon={ACCOUNT_ICONS[account.type]} color="var(--accent)" size={40} />
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold">{account.name}</h2>
                  <p className="text-xs text-muted-foreground">{account.archived ? "Archived" : ACCOUNT_TYPE_LABELS[account.type]}</p>
                </div>
              </div>
              <p className="mt-4 text-sm text-muted-foreground">Balance</p>
              <p className={cn("amount truncate text-[32px] leading-tight font-semibold md:text-4xl", balance < 0 && "text-negative")}>{formatMoney(balance, data.currency)}</p>
            </Card>
            <Card className="px-3 md:px-4">
              {rows.length === 0 ? <EmptyState icon={Inbox} text="No activity yet" /> : <LedgerList data={data} rows={rows} signedForAccount={account.id} onEdit={(id) => workspace.openDialog({ kind: "transaction", id })} />}
            </Card>
          </>
        );
      }}
    </PageGate>
  );
}

function CategoryList({ data, kind }: { data: WorkspaceData; kind: CategoryKind }) {
  const workspace = useWorkspace();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const title = kind === "income" ? "Income categories" : "Expense categories";
  const inputId = `new-${kind}-category`;
  const categories = data.categories.filter((category) => category.kind === kind);
  return (
    <Card aria-labelledby={`${kind}-categories-title`}>
      <SectionTitle id={`${kind}-categories-title`}>{title}</SectionTitle>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {kind === "income" ? "Used when you add income." : "Used for expenses, splits and bills."}
      </p>
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void workspace.saveCategory(name, kind).then((result) => {
            if (result.ok) {
              setName("");
              setMessage(null);
            } else setMessage(result.error);
          });
        }}
      >
        <div className="min-w-0 flex-1"><Field label={kind === "income" ? "New income category" : "New expense category"} htmlFor={inputId}><Input id={inputId} value={name} onChange={(event) => setName(event.target.value)} /></Field></div>
        <Button type="submit" className="h-11"><Plus aria-hidden="true" /> Add</Button>
      </form>
      {message ? <p role="alert" className="mt-2 text-sm text-negative">{message}</p> : null}
      <ul className="mt-3">
        {categories.map((category) => {
          const style = kind === "income" ? INCOME_STYLE : styleFor(category.name);
          return (
            <li key={category.id} className="group flex items-center gap-3">
              <IconCircle icon={style.icon} color={style.color} />
              <div className="flex min-h-14 min-w-0 flex-1 items-center gap-2 border-b border-border group-last:border-b-0">
                <Link className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium hover:underline" href={`/transactions?category=${category.id}`}>
                  <Dot color={style.color} />
                  <span className="truncate">{category.name}</span>
                  {category.archived ? <Badge>Archived</Badge> : null}
                </Link>
                {category.archived ? null : (
                  <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label={`Archive ${category.name}`} title="Archive" onClick={() => void workspace.archiveCategory(category.id)}>
                    <Archive aria-hidden="true" />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function SettingsScreen() {
  const workspace = useWorkspace();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <PageGate title="Settings">
      {(data) => {
        const locked = hasFinancialRecord(data);
        return (
          <div className="grid min-w-0 gap-4 lg:max-w-2xl">
            <Card aria-labelledby="workspace-title">
              <SectionTitle id="workspace-title">Workspace</SectionTitle>
              <div className="mt-3 grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="currency" className="text-sm font-medium">Currency</label>
                  {locked ? <Badge tone="neutral"><Lock aria-hidden="true" className="mr-1 h-3 w-3" />Locked</Badge> : null}
                </div>
                <Select id="currency" aria-describedby="currency-hint" value={data.currency} disabled={locked} onChange={(event) => void workspace.setCurrency(event.target.value).then((result) => setMessage(result.ok ? null : result.error))}>
                  {CURRENCIES.map((currency) => <option key={currency} value={currency}>{currency}</option>)}
                </Select>
                <p id="currency-hint" className="text-xs text-muted-foreground">
                  {locked ? `Locked because ${CURRENCY_LOCK_REASON}` : "Editable until the first record."}
                </p>
              </div>
              {message ? <p role="alert" className="mt-2 text-sm text-negative">{message}</p> : null}
            </Card>
            <CategoryList data={data} kind="income" />
            <CategoryList data={data} kind="expense" />
            <PayeeRulesCard data={data} />
            <RemindersCard data={data} />
            <DuplicatesCard data={data} />
            <Card aria-labelledby="data-title">
              <SectionTitle id="data-title">Data</SectionTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">CSV columns:</p>
              <p className="mt-1 overflow-x-auto rounded-lg bg-surface-muted px-2 py-1.5 font-mono text-xs break-all">{CSV_HEADER.join(",")}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => workspace.openDialog({ kind: "import" })}><Upload aria-hidden="true" /> Import CSV</Button>
                <Button type="button" variant="outline" onClick={() => downloadCsv(data, data.transactions)}><Download aria-hidden="true" /> Export CSV</Button>
                <InstallAppButton />
              </div>
              <BackupActions data={data} />
            </Card>
          </div>
        );
      }}
    </PageGate>
  );
}

export function AuthScreen() {
  const workspace = useWorkspace();
  const router = useRouter();
  const [mode, setMode] = useState<"sign-in" | "create" | "reset">("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [showResend, setShowResend] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const hydrated = useHydrated();
  useEffect(() => {
    if (hydrated && (workspace.mode === "sample" || workspace.mode === "user")) router.replace("/overview");
  }, [hydrated, router, workspace.mode]);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const reason = query.get("auth_error") ?? hash.get("error_code") ?? hash.get("error");
    if (!reason) return;
    setMessage(
      /expired|otp/i.test(reason)
        ? "That confirmation link expired. Enter your email and resend it."
        : "That link didn't work. Enter your email and resend it.",
    );
    setShowResend(true);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);
  if (!hydrated || workspace.mode === "loading") return <p role="status" className="p-6 text-sm text-muted-foreground">Loading Kinsenas…</p>;
  if (workspace.mode === "sample" || workspace.mode === "user") {
    return <p role="status" className="p-6 text-sm text-muted-foreground">Opening your workspace…</p>;
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    if (!email.includes("@")) {
      setMessage("Enter an email address.");
      return;
    }
    if (mode === "reset") {
      const result = await workspace.requestPasswordReset(email);
      setMessage(result.ok ? "If that account exists, a reset link is on its way." : result.error);
      return;
    }
    if (password.length < 8) {
      setMessage("Use a password of at least 8 characters.");
      return;
    }
    const result = mode === "create" ? await workspace.signUp(email, password) : await workspace.signIn(email, password);
    if (!result.ok) {
      setMessage(result.error);
      if (/confirm|expired/i.test(result.error)) setShowResend(true);
    } else if ("needsConfirmation" in result && result.needsConfirmation) {
      setMessage("Check your email to confirm the account, then sign in.");
      setShowResend(true);
      setCooldown(60);
    }
  }
  async function resend() {
    if (!email.includes("@")) {
      setMessage("Enter the email you signed up with.");
      return;
    }
    const result = await workspace.resendConfirmation(email);
    setMessage(result.ok ? "New confirmation email sent. Check your inbox and spam." : result.error);
    if (result.ok) setCooldown(60);
  }
  return (
    <main className="mx-auto grid min-h-full w-full max-w-sm content-center gap-6 px-4 py-10">
      <div className="grid gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary text-primary-foreground"><Wallet aria-hidden="true" className="h-5 w-5" /></span>
        <h1 className="text-2xl font-semibold">Kinsenas</h1>
        <p className="text-sm text-muted-foreground">Budget by payday, not by month.</p>
      </div>
      {workspace.bootError ? <p role="alert" className="text-sm text-negative">{workspace.bootError}</p> : null}
      <Card>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <Field label="Email" htmlFor="auth-email"><Input id="auth-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
          {mode === "reset" ? null : <Field label="Password" htmlFor="auth-password"><Input id="auth-password" type="password" autoComplete={mode === "create" ? "new-password" : "current-password"} value={password} onChange={(event) => setPassword(event.target.value)} /></Field>}
          {message ? <p role="status" className="text-sm">{message}</p> : null}
          <Button type="submit" className="h-11">{mode === "create" ? "Create account" : mode === "reset" ? "Send reset link" : "Sign in"}</Button>
          {showResend && mode !== "reset" ? (
            <Button type="button" variant="outline" disabled={cooldown > 0} onClick={() => void resend()}>
              {cooldown > 0 ? `Resend confirmation (${cooldown}s)` : "Resend confirmation"}
            </Button>
          ) : null}
        </form>
        <div className="mt-3 flex flex-wrap justify-between gap-2">
          <Button type="button" variant="ghost" className="px-2" onClick={() => setMode(mode === "create" ? "sign-in" : "create")}>{mode === "create" ? "Have an account? Sign in" : "Create account"}</Button>
          <Button type="button" variant="ghost" className="px-2" onClick={() => setMode(mode === "reset" ? "sign-in" : "reset")}>{mode === "reset" ? "Back to sign in" : "Reset password"}</Button>
          {showResend || mode === "reset" ? null : (
            <Button type="button" variant="ghost" className="px-2" onClick={() => setShowResend(true)}>Didn&apos;t get the email?</Button>
          )}
        </div>
      </Card>
      <section aria-labelledby="sample-heading" className="grid gap-3">
        <h2 id="sample-heading" className="text-sm font-medium text-muted-foreground">Or explore a sample</h2>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" onClick={() => workspace.enterSample("filled")}>Filled sample</Button>
          <Button type="button" variant="outline" onClick={() => workspace.enterSample("empty")}>Empty sample</Button>
        </div>
      </section>
    </main>
  );
}

export function ResetPasswordScreen() {
  const workspace = useWorkspace();
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  return (
    <main className="mx-auto grid min-h-full w-full max-w-sm content-center gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">Choose a new password</h1>
      <Card className="grid gap-4">
        <Field label="New password" htmlFor="new-password"><Input id="new-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
        {message ? <p role="status" className="text-sm">{message}</p> : null}
        <Button type="button" onClick={() => void workspace.updatePassword(password).then((result) => setMessage(result.ok ? "Password updated. You can return to Kinsenas." : result.error))}>Update password</Button>
      </Card>
    </main>
  );
}
