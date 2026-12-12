"use client";

import { ArrowLeftRight, CalendarDays, Camera, ChevronLeft, ChevronRight, ImageUp, Pin, PinOff, ScanLine, SkipForward, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { addMonths, diffDays, formatDisplayDate, formatISODate, formatMonthYear, isValidISODate, lastDayOfMonth, parseISODate, todayISO } from "@/lib/domain/dates";
import { parseCsvImport, sampleCsvTemplate, type ParsedRow } from "@/lib/domain/csv";
import { activeAccounts } from "@/lib/domain/ledger";
import { paydaysInMonth, paydayWorkspaceState, periodContaining } from "@/lib/domain/periods";
import {
  ACCOUNT_TYPES,
  ACCOUNT_TYPE_LABELS,
  BILL_MAX_EVERY,
  BILL_MAX_PAYMENTS,
  BILL_UNIT_LABELS,
  CURRENCIES,
  type AccountType,
  type BillUnit,
  type Category,
  type CategoryKind,
  type TxType,
} from "@/lib/domain/types";
import { describeSchedule, finalOccurrence, nextOccurrences, occurrenceInfo, scheduleError } from "@/lib/domain/bills";
import { formatMoney, parseMoneyInput, roundMoney } from "@/lib/domain/money";
import { canSaveTransaction, leftToAssign } from "@/lib/domain/validation";
import type { TransactionInput } from "@/lib/domain/mutate";
import { Badge, Button, buttonVariants, Checkbox, Dialog, Field, Input, Label, MoneyInput, Select, Switch, TextArea } from "@/components/ui";
import { matchKnownPayee, readReceipt } from "@/lib/domain/receipt";
import { matchPayeeRule, ruleChoice } from "@/lib/domain/payee-rules";
import { paydaysUntil } from "@/lib/domain/goals";
import { useWorkspace, type BillDraft } from "@/components/workspace";
import { normalizeText, payeeSuggestions } from "@/lib/domain/search";
import { ACCEPTED_FORMATS, detectStatementFormat, type StatementParse } from "@/lib/domain/statement-formats";
import { looksLikeMariApp, MARI_APP_LABEL, parseMariAppWords } from "@/lib/domain/statement-screenshot";
import { APP_SCREENSHOT_LABEL, looksLikeAppList, parseAppListWords } from "@/lib/domain/app-screenshot";
import { inDateRange, NEW_OTHER_CATEGORY, OTHER_CATEGORY_NAME, planStatementImport, type PreviewRow, type PreviewStatus, type RowChoice, type TransferLink } from "@/lib/domain/statement-import";
import { cn } from "@/lib/utils";

function choices<T extends { id: string; archived: boolean }>(items: T[], current: string) {
  return items.filter((item) => !item.archived || item.id === current);
}

function categoriesOf(categories: Category[], kind: CategoryKind) {
  return categories.filter((category) => category.kind === kind);
}

export function DialogHost() {
  const { dialog } = useWorkspace();
  if (!dialog) return null;
  if (dialog.kind === "expense" || dialog.kind === "income" || dialog.kind === "transfer" || dialog.kind === "transaction") {
    const key = dialog.kind === "transaction" ? dialog.id : dialog.kind === "expense" && dialog.file ? `receipt-${fileKey([dialog.file])}` : dialog.kind;
    return <TransactionDialog key={key} dialog={dialog} />;
  }
  if (dialog.kind === "schedule") return <ScheduleDialog />;
  if (dialog.kind === "account") return <AccountDialog />;
  if (dialog.kind === "limit") return <LimitDialog />;
  if (dialog.kind === "import") return <ImportDialog key={dialog.files ? fileKey(dialog.files) : "import"} files={dialog.files} />;
  if (dialog.kind === "shared") return <SharedDialog key={fileKey(dialog.files)} files={dialog.files} />;
  if (dialog.kind === "bill") return <BillDialog key={dialog.id ?? dialog.draft?.name ?? "new"} billId={dialog.id} draft={dialog.draft} />;
  if (dialog.kind === "goal") return <GoalDialog goalId={dialog.id} />;
  if (dialog.kind === "link-bill") return <LinkBillDialog billId={dialog.billId} occurrenceDate={dialog.occurrenceDate} />;
  return null;
}

/** Tells shared files apart, so sharing again opens a fresh dialog. */
function fileKey(files: File[]): string {
  return files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join("|");
}

/** Images shared to Kinsenas: one receipt for an expense, or bank app screenshots to import. */
function SharedDialog({ files }: { files: File[] }) {
  const workspace = useWorkspace();
  const [urls] = useState(() => files.slice(0, 6).map((file) => URL.createObjectURL(file)));
  useEffect(() => () => urls.forEach((url) => URL.revokeObjectURL(url)), [urls]);
  const one = files.length === 1;
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) workspace.closeDialog(); }}
      title="What did you share?"
      description={one ? "Kinsenas reads it on this device. Nothing is saved until you confirm." : `${files.length} images. Kinsenas reads them on this device. Nothing is saved until you confirm.`}
    >
      <div className="flex flex-wrap gap-2" aria-hidden="true">
        {urls.map((url) => (
          // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable image
          <img key={url} src={url} alt="" className="h-24 w-16 rounded-lg border border-border object-cover" />
        ))}
      </div>
      <div className="grid gap-2">
        <Button type="button" disabled={!one} onClick={() => workspace.openDialog({ kind: "expense", scan: true, file: files[0] })}>
          <ScanLine aria-hidden="true" /> A receipt: add it as an expense
        </Button>
        {one ? null : <p className="-mt-1 text-xs text-muted-foreground">Share one receipt photo at a time.</p>}
        <Button type="button" variant="outline" onClick={() => workspace.openDialog({ kind: "import", files })}>
          <ImageUp aria-hidden="true" /> Bank app screenshots: import transactions
        </Button>
      </div>
    </Dialog>
  );
}

type TransactionDialogRequest =
  | { kind: "expense"; scan?: boolean; file?: File }
  | { kind: "income" | "transfer" }
  | { kind: "transaction"; id: string };

type ReceiptFlags = Partial<Record<"amount" | "date" | "payee", string>>;

/** A receipt photo being read for a new expense. The photo is an object URL, shown here and never uploaded. */
type ReceiptState =
  | { step: "reading"; photo: string }
  | { step: "read"; photo: string; flags: ReceiptFlags }
  | { step: "error"; photo: string; message: string };

function TransactionDialog({ dialog }: { dialog: TransactionDialogRequest }) {
  const workspace = useWorkspace();
  const data = workspace.data;
  const existing = dialog.kind === "transaction" ? data?.transactions.find((item) => item.id === dialog.id) : undefined;
  const existingSplits = existing ? data?.splits.filter((split) => split.transactionId === existing.id) ?? [] : [];
  const formId = useId();
  const [type, setType] = useState<TxType>(existing?.type ?? (dialog.kind === "transaction" ? "expense" : dialog.kind));
  const [amount, setAmount] = useState(existing ? String(existing.amount) : "");
  const [date, setDate] = useState(existing?.date ?? todayISO());
  const [accountId, setAccountId] = useState(existing?.accountId ?? "");
  const [destinationAccountId, setDestinationAccountId] = useState(existing?.destinationAccountId ?? "");
  const [categoryId, setCategoryId] = useState(existing?.categoryId ?? "");
  const [bucketId, setBucketId] = useState(existing?.bucketId ?? "");
  const [payee, setPayee] = useState(existing?.payee ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const [savingsContribution, setSavingsContribution] = useState(Boolean(existing?.savingsGoalId));
  const [savingsGoalId, setSavingsGoalId] = useState(existing?.savingsGoalId ?? "");
  const [split, setSplit] = useState(existingSplits.length > 0);
  const [lines, setLines] = useState(
    existingSplits.length > 0
      ? existingSplits.map((line) => ({ categoryId: line.categoryId, bucketId: line.bucketId, amount: String(line.amount) }))
      : [{ categoryId: "", bucketId: "", amount: "" }],
  );
  const [pin, setPin] = useState(false);
  const [paydaySalary, setPaydaySalary] = useState(Boolean(existing?.paydaySalary));
  // Fields the user chose by hand; a payee suggestion never overwrites them.
  const [touched, setTouched] = useState({ category: Boolean(existing), bucket: Boolean(existing) });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [ruleUsed, setRuleUsed] = useState<string | null>(null);
  const sharedReceipt = dialog.kind === "expense" ? dialog.file : undefined;
  const [scanOpen, setScanOpen] = useState(dialog.kind === "expense" && (dialog.scan === true || Boolean(sharedReceipt)));
  const [receipt, setReceipt] = useState<ReceiptState | null>(null);
  const receiptReadId = useRef(0);
  const photo = receipt?.photo;
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo); }, [photo]);
  const receiptStarted = useRef(false);
  const hasData = Boolean(data);
  useEffect(() => {
    if (!sharedReceipt || !hasData || receiptStarted.current) return;
    receiptStarted.current = true;
    // A receipt shared to Kinsenas is read as if picked here, once the form has rendered.
    void Promise.resolve().then(() => scanReceipt(sharedReceipt));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the shared photo
  }, [sharedReceipt, hasData]);
  if (!data) return null;

  const parsedAmount = parseMoneyInput(amount) ?? 0;
  const categoryKind: CategoryKind = type === "income" ? "income" : "expense";
  const kindCategories = categoriesOf(data.categories, categoryKind);
  const salaryAvailable = periodContaining(data.paydays, date) !== null;
  const suggestions = type === "transfer" ? [] : payeeSuggestions(data, type, payee);

  function changePayee(value: string) {
    setPayee(value);
    if (type === "transfer") return;
    // A payee rule comes first; what it leaves open comes from the earlier payee. Hand-picked fields stay.
    const rule = matchPayeeRule(data!.payeeRules, categoryKind, value);
    const fromRule = ruleChoice(data!, rule);
    setRuleUsed(rule && (fromRule.categoryId || fromRule.bucketId) ? rule.pattern : null);
    const match = payeeSuggestions(data!, type, value, 50).find((item) => normalizeText(item.payee) === normalizeText(value));
    const matchCategory =
      match?.categoryId && data!.categories.some((item) => item.id === match.categoryId && item.kind === categoryKind) ? match.categoryId : null;
    const nextCategory = fromRule.categoryId ?? matchCategory;
    const nextBucket = type === "expense" ? fromRule.bucketId ?? match?.bucketId ?? null : null;
    if (!touched.category && nextCategory) setCategoryId(nextCategory);
    if (type === "expense" && !touched.bucket && nextBucket) setBucketId(nextBucket);
  }

  function changeType(next: TxType) {
    setType(next);
    // A category belongs to income or to expenses; switching type clears one that no longer fits.
    const nextKind: CategoryKind = next === "income" ? "income" : "expense";
    const current = data?.categories.find((category) => category.id === categoryId);
    if (current && current.kind !== nextKind) setCategoryId("");
    if (next !== "transfer") {
      setSavingsContribution(false);
      setSavingsGoalId("");
    }
  }
  async function scanReceipt(file: File) {
    const id = ++receiptReadId.current;
    const photoUrl = URL.createObjectURL(file);
    setReceipt({ step: "reading", photo: photoUrl });
    setMessage(null);
    try {
      const { readReceiptPhoto } = await import("@/lib/ocr/read-receipt");
      const result = await readReceiptPhoto(file);
      if (id !== receiptReadId.current) return;
      if (!result.ok) {
        setReceipt({ step: "error", photo: photoUrl, message: result.message });
        return;
      }
      const read = readReceipt(result.lines, todayISO());
      if (!read.total && !read.date && !read.store) {
        setReceipt({ step: "error", photo: photoUrl, message: "No receipt details could be read. Try a sharper, well-lit photo with the whole receipt in view, or fill in the form." });
        return;
      }
      const flags: ReceiptFlags = {};
      if (read.total) {
        setAmount(read.total.value.toFixed(2));
        if (!read.total.sure) flags.amount = read.total.why;
      } else flags.amount = "No total was found. Enter the amount.";
      if (read.date) {
        setDate(read.date.value);
        if (!read.date.sure) flags.date = read.date.why;
      } else flags.date = "No date was found, so today is filled in.";
      if (read.store) {
        const known = matchKnownPayee(read.store.value, payeeSuggestions(data!, "expense", "", 500).map((item) => item.payee));
        changePayee(known ?? read.store.value);
        if (!known) flags.payee = read.store.why;
      } else flags.payee = "No store name was found.";
      setReceipt({ step: "read", photo: photoUrl, flags });
    } catch {
      if (id !== receiptReadId.current) return;
      setReceipt({ step: "error", photo: photoUrl, message: "The receipt reader could not start. Try again." });
    }
  }

  function pickReceipt(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void scanReceipt(file);
  }

  const fromReceipt = receipt?.step === "read" && !existing;
  const flags = receipt?.step === "read" ? receipt.flags : {};
  const flag = (key: keyof ReceiptFlags) =>
    flags[key] ? <p className="text-xs font-semibold text-warning">{flags[key]}</p> : null;

  const draftSplits = split
    ? lines.map((line) => ({
        categoryId: line.categoryId || null,
        bucketId: line.bucketId || null,
        amount: parseMoneyInput(line.amount) ?? 0,
      }))
    : [];
  const draft = {
    type,
    amount: parsedAmount,
    date,
    accountId: accountId || null,
    destinationAccountId: type === "transfer" ? destinationAccountId || null : null,
    categoryId: type === "transfer" || split ? null : categoryId || null,
    bucketId: type === "expense" && !split ? bucketId || null : null,
    savingsContribution: type === "transfer" && savingsContribution,
    savingsGoalId: type === "transfer" && savingsContribution ? savingsGoalId || null : null,
    splits: draftSplits,
  };
  const check = canSaveTransaction(draft);
  const canTransfer = activeAccounts(data.accounts).length >= 2 || existing?.type === "transfer";
  const currency = data.currency;

  async function save() {
    const input: TransactionInput = {
      ...draft,
      payee,
      note,
      pin: type === "expense" && !split && pin,
      paydaySalary: type === "income" && paydaySalary && salaryAvailable,
    };
    const result = await workspace.saveTransaction(input, existing?.id);
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) workspace.closeDialog(); }}
      title={existing ? "Edit transaction" : type === "income" ? "Add income" : type === "transfer" ? "Transfer money" : fromReceipt ? "Add expense from receipt" : "Add expense"}
      description="Amount, date, and account are required. Payee and note are stored as text."
    >
      <>
      {!existing && type === "expense" ? (
        scanOpen || receipt ? (
          <section aria-label="Scan a receipt" className="grid gap-3 rounded-xl border border-border bg-surface-muted/60 p-3">
            <div className="flex flex-wrap gap-2">
              <label className={cn(buttonVariants({ variant: "soft" }), "cursor-pointer focus-within:ring-2 focus-within:ring-ring")}>
                <Camera aria-hidden="true" /> Take photo
                <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={pickReceipt} />
              </label>
              <label className={cn(buttonVariants({ variant: "outline" }), "cursor-pointer focus-within:ring-2 focus-within:ring-ring")}>
                <ImageUp aria-hidden="true" /> Upload photo
                <input type="file" accept="image/*" className="sr-only" onChange={pickReceipt} />
              </label>
            </div>
            {receipt?.step === "reading" ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
                Reading the receipt on this device…
              </p>
            ) : null}
            {receipt?.step === "error" ? <p role="alert" className="rounded-xl bg-negative-soft px-3 py-2 text-sm text-negative">{receipt.message}</p> : null}
            {receipt?.step === "read" ? (
              <div className="flex items-start gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable image */}
                <img src={receipt.photo} alt="The scanned receipt" className="h-24 w-[4.5rem] shrink-0 rounded-lg border border-border object-cover" />
                <p className="text-sm">
                  Filled in from the receipt. Check the details and choose a category and bucket, then add it.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Read on this device. The photo is not uploaded or kept.</p>
            )}
          </section>
        ) : (
          <Button type="button" variant="outline" className="justify-self-start" onClick={() => setScanOpen(true)}>
            <ScanLine aria-hidden="true" /> Scan a receipt
          </Button>
        )
      ) : null}
      <Field label="Type" htmlFor={`${formId}-type`}>
        <Select id={`${formId}-type`} value={type} onChange={(event) => changeType(event.target.value as TxType)}>
          <option value="expense">Expense</option>
          <option value="income">Income</option>
          <option value="transfer" disabled={!canTransfer}>Transfer</option>
        </Select>
      </Field>
      {type === "transfer" && !canTransfer ? <p className="text-sm text-muted-foreground">Transfer money is unavailable until at least two accounts are active.</p> : null}
      <Field label="Amount" htmlFor={`${formId}-amount`}>
        <MoneyInput id={`${formId}-amount`} currency={currency} value={amount} onChange={(event) => setAmount(event.target.value)} />
        {flag("amount")}
      </Field>
      <Field label="Date" htmlFor={`${formId}-date`}>
        <Input id={`${formId}-date`} type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        {flag("date")}
      </Field>
      <Field label="Account" htmlFor={`${formId}-account`}>
        <Select id={`${formId}-account`} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
          <option value="">Choose an account</option>
          {choices(data.accounts, accountId).map((account) => (
            <option key={account.id} value={account.id}>{account.name}{account.archived ? " (archived)" : ""}</option>
          ))}
        </Select>
      </Field>
      {type === "transfer" ? (
        <>
          <Field label="Destination account" htmlFor={`${formId}-dest`}>
            <Select id={`${formId}-dest`} value={destinationAccountId} onChange={(event) => setDestinationAccountId(event.target.value)}>
              <option value="">Choose a destination</option>
              {choices(data.accounts, destinationAccountId).filter((account) => account.id !== accountId).map((account) => (
                <option key={account.id} value={account.id}>{account.name}</option>
              ))}
            </Select>
          </Field>
          <Checkbox
            id={`${formId}-save`}
            checked={savingsContribution}
            onCheckedChange={(checked) => { setSavingsContribution(checked); if (!checked) setSavingsGoalId(""); }}
            label="Mark as a savings contribution"
          />
          {savingsContribution ? (
            <Field label="Savings goal" htmlFor={`${formId}-goal`}>
              <Select id={`${formId}-goal`} value={savingsGoalId} onChange={(event) => setSavingsGoalId(event.target.value)}>
                <option value="">Choose a goal</option>
                {data.goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}
              </Select>
            </Field>
          ) : null}
        </>
      ) : null}
      {type === "expense" ? (
        <Checkbox
          id={`${formId}-split`}
          checked={split}
          onCheckedChange={(checked) => setSplit(checked)}
          label="Split this expense"
        />
      ) : null}
      {type !== "transfer" && !split ? (
        <Field label={type === "income" ? "Income category" : "Expense category"} htmlFor={`${formId}-category`}>
          <Select id={`${formId}-category`} value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setTouched((current) => ({ ...current, category: true })); }}>
            <option value="">Choose a category</option>
            {choices(kindCategories, categoryId).map((category) => (
              <option key={category.id} value={category.id}>{category.name}{category.archived ? " (archived)" : ""}</option>
            ))}
          </Select>
        </Field>
      ) : null}
      {type === "expense" && !split ? (
        <Field label="Budget bucket" htmlFor={`${formId}-bucket`}>
          <Select id={`${formId}-bucket`} value={bucketId} onChange={(event) => { setBucketId(event.target.value); setTouched((current) => ({ ...current, bucket: true })); }}>
            <option value="">Choose a budget bucket</option>
            {choices(data.buckets, bucketId).map((bucket) => (
              <option key={bucket.id} value={bucket.id}>{bucket.name}{bucket.archived ? " (archived)" : ""}</option>
            ))}
          </Select>
        </Field>
      ) : null}
      {type === "expense" && split ? (
        <div className="grid gap-3">
          <p className="amount text-sm">Left to assign: {formatMoney(leftToAssign(parsedAmount, draftSplits), currency)}</p>
          {lines.map((line, index) => (
            <div key={`${formId}-line-${index}`} className="grid gap-2 rounded-lg border border-border p-2">
              <Field label={`Line ${index + 1} category`} htmlFor={`${formId}-line-${index}-category`}>
                <Select id={`${formId}-line-${index}-category`} value={line.categoryId} onChange={(event) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, categoryId: event.target.value } : item))}>
                  <option value="">Choose a category</option>
                  {choices(categoriesOf(data.categories, "expense"), line.categoryId).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                </Select>
              </Field>
              <Field label={`Line ${index + 1} budget bucket`} htmlFor={`${formId}-line-${index}-bucket`}>
                <Select id={`${formId}-line-${index}-bucket`} value={line.bucketId} onChange={(event) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, bucketId: event.target.value } : item))}>
                  <option value="">Choose a budget bucket</option>
                  {choices(data.buckets, line.bucketId).map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.name}</option>)}
                </Select>
              </Field>
              <Field label={`Line ${index + 1} amount`} htmlFor={`${formId}-line-${index}-amount`}>
                <MoneyInput id={`${formId}-line-${index}-amount`} currency={currency} value={line.amount} onChange={(event) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, amount: event.target.value } : item))} />
              </Field>
              <Button type="button" variant="ghost" aria-label={`Remove split line ${index + 1}`} onClick={() => setLines(lines.filter((_, itemIndex) => itemIndex !== index))}><X aria-hidden="true" /> Remove line</Button>
            </div>
          ))}
          <Button type="button" variant="outline" onClick={() => setLines([...lines, { categoryId: "", bucketId: "", amount: "" }])}>Add split line</Button>
        </div>
      ) : null}
      <Field
        label="Payee"
        htmlFor={`${formId}-payee`}
        hint={type === "transfer" ? undefined : "Pick a previous payee to fill in the category you usually use with it."}
      >
        <Input
          id={`${formId}-payee`}
          list={suggestions.length > 0 ? `${formId}-payees` : undefined}
          autoComplete="off"
          value={payee}
          onChange={(event) => changePayee(event.target.value)}
        />
        {flag("payee")}
        {ruleUsed && !(touched.category && touched.bucket) ? <p className="text-xs text-primary">Filled in by the payee rule “{ruleUsed}”. Anything you pick yourself stays.</p> : null}
        {suggestions.length > 0 ? (
          <datalist id={`${formId}-payees`}>
            {suggestions.map((item) => <option key={item.payee} value={item.payee} />)}
          </datalist>
        ) : null}
      </Field>
      <Field label="Note" htmlFor={`${formId}-note`}>
        <TextArea id={`${formId}-note`} value={note} onChange={(event) => setNote(event.target.value)} />
      </Field>
      {type === "expense" && !split ? (
        <Checkbox id={`${formId}-pin`} checked={pin} onCheckedChange={setPin} label={<span className="inline-flex items-center gap-2"><Pin aria-hidden="true" className="h-4 w-4" /> Pin as a saved expense</span>} />
      ) : null}
      {type === "income" ? (
        <Checkbox
          id={`${formId}-salary`}
          checked={paydaySalary && salaryAvailable}
          onCheckedChange={setPaydaySalary}
          label="Payday salary"
          disabled={!salaryAvailable}
        />
      ) : null}
      {type === "income" && !salaryAvailable ? (
        <p className="text-sm text-muted-foreground">
          {paydaySalary ? "This date is outside a saved payday period, so it will be saved as ordinary income. " : ""}
          Payday salary can be marked once this date falls in a payday period that has a following payday.
        </p>
      ) : null}
      {type === "expense" && data.savedExpenses.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">Saved expenses</h3>
          <ul className="grid gap-2">
            {data.savedExpenses.map((saved) => (
              <li key={saved.id} className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  className="text-left text-sm underline"
                  onClick={() => {
                    setType("expense");
                    setAmount(String(saved.amount));
                    setAccountId(saved.accountId);
                    setCategoryId(saved.categoryId);
                    setBucketId(saved.bucketId);
                    setPayee(saved.payee);
                    setSplit(false);
                  }}
                >
                  Use {saved.payee || "saved expense"} ({formatMoney(saved.amount, currency)})
                </button>
                <Button type="button" variant="ghost" aria-label={`Unpin ${saved.payee || "saved expense"}`} onClick={() => void workspace.deleteSavedExpense(saved.id)}><PinOff aria-hidden="true" /> Unpin</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      </>
      {check.ok ? null : <ul className="text-sm text-muted-foreground">{check.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!check.ok} onClick={() => void save()}>{fromReceipt ? "Add expense" : "Save"}</Button>
        {existing ? <Button type="button" variant="destructive" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden="true" /> Delete</Button> : null}
      </div>
      {confirmDelete && existing ? (
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <p>Delete this transaction? An expense is removed from bucket spent. A savings transfer reduces that goal.</p>
          <Button type="button" variant="destructive" onClick={() => void workspace.deleteTransaction(existing.id).then((result) => result.ok ? workspace.closeDialog() : setMessage(result.error))}><Trash2 aria-hidden="true" /> Confirm delete</Button>
        </div>
      ) : null}
    </Dialog>
  );
}

function ScheduleDialog() {
  const workspace = useWorkspace();
  const dialog = workspace.dialog;
  const year = dialog?.kind === "schedule" ? dialog.year : undefined;
  const month = dialog?.kind === "schedule" ? dialog.month : undefined;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) workspace.closeDialog(); }} title="Paydays" description="Each calendar month stores its own payday dates. Saving one month does not change another.">
      {workspace.data ? <ScheduleForm year={year} month={month} onDone={workspace.closeDialog} /> : null}
    </Dialog>
  );
}

export function ScheduleForm({ year, month, onDone }: { year?: number; month?: number; onDone?: () => void }) {
  const workspace = useWorkspace();
  const formId = useId();
  const today = parseISODate(todayISO());
  const [cursor, setCursor] = useState({ year: year ?? today.y, month: month ?? today.m });
  const saved = paydaysInMonth(workspace.data?.paydays ?? [], cursor.year, cursor.month);
  const [first, setFirst] = useState(saved[0] ?? "");
  const [second, setSecond] = useState(saved[1] ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const label = formatMonthYear(cursor.year, cursor.month);
  const min = formatISODate(cursor.year, cursor.month, 1);
  const max = formatISODate(cursor.year, cursor.month, lastDayOfMonth(cursor.year, cursor.month));
  const next = addMonths(cursor.year, cursor.month, 1);
  const nextSaved = paydaysInMonth(workspace.data?.paydays ?? [], next.year, next.month);
  const valid = isValidISODate(first) && first >= min && first <= max && (second === "" || (isValidISODate(second) && second >= min && second <= max && second !== first));

  useEffect(() => {
    const dates = paydaysInMonth(workspace.data?.paydays ?? [], cursor.year, cursor.month);
    setFirst(dates[0] ?? "");
    setSecond(dates[1] ?? "");
  }, [cursor.month, cursor.year, workspace.data?.paydays]);

  useEffect(() => {
    setMessage(null);
  }, [cursor.month, cursor.year]);

  function shift(offset: number) {
    const moved = addMonths(cursor.year, cursor.month, offset);
    setCursor({ year: moved.year, month: moved.month });
  }

  async function save() {
    const dates = [first, second].filter(Boolean);
    const result = await workspace.saveMonthPaydays(cursor.year, cursor.month, dates);
    if (result.ok) {
      setMessage(`Saved ${label}.`);
      onDone?.();
    } else setMessage(result.error);
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" className="h-11 w-11" aria-label="Previous month" title="Previous month" onClick={() => shift(-1)}><ChevronLeft aria-hidden="true" /></Button>
        <h3 className="text-base font-semibold">{label}</h3>
        <Button type="button" variant="outline" className="h-11 w-11" aria-label="Next month" title="Next month" onClick={() => shift(1)}><ChevronRight aria-hidden="true" /></Button>
      </div>
      {saved.length === 0 ? (
        <div>
          <p className="text-sm font-medium">No payday in {label}</p>
          <p className="text-xs text-muted-foreground">One date. Add another only if you are paid twice.</p>
        </div>
      ) : null}
      <Field label="Payday date" htmlFor={`${formId}-first`}>
        <Input id={`${formId}-first`} type="date" min={min} max={max} value={first} onChange={(event) => setFirst(event.target.value)} />
      </Field>
      <Field label="Second payday date" htmlFor={`${formId}-second`} hint="Optional. Only if this month has two paydays.">
        <Input id={`${formId}-second`} type="date" min={min} max={max} value={second} onChange={(event) => setSecond(event.target.value)} />
      </Field>
      {first && second && first === second ? <p role="alert" className="text-sm text-destructive">Choose a different day. This month’s two paydays have to be different days.</p> : null}
      {message ? (
        <p role={message.startsWith("Saved ") ? "status" : "alert"} className={`text-sm ${message.startsWith("Saved ") ? "" : "text-destructive"}`}>
          {message}
        </p>
      ) : null}
      <Button type="button" disabled={!valid} onMouseDown={(event) => event.preventDefault()} onClick={() => void save()}>
        Save {label}
      </Button>
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <CalendarDays aria-hidden="true" className="h-4 w-4 shrink-0" />
        {nextSaved.length === 0
          ? `${formatMonthYear(next.year, next.month)}: none`
          : `${formatMonthYear(next.year, next.month)}: ${nextSaved.join(", ")}`}
      </p>
    </div>
  );
}

function missingPaydayMessage(paydays: string[], date: string): string | null {
  if (periodContaining(paydays, date)) return null;
  const state = paydayWorkspaceState(paydays, date);
  if (state.kind === "ready") return null;
  return `${formatMonthYear(state.year, state.month)} needs a payday before this payment can be linked.`;
}

function AccountDialog() {
  const workspace = useWorkspace();
  const formId = useId();
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("debit");
  const [opening, setOpening] = useState("0");
  const [message, setMessage] = useState<string | null>(null);
  const amount = parseMoneyInput(opening, true);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) workspace.closeDialog(); }} title="Add account" description="Opening balance can be negative.">
      <Field label="Name" htmlFor={`${formId}-name`}>
        <Input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Type" htmlFor={`${formId}-type`}>
        <Select id={`${formId}-type`} value={type} onChange={(event) => setType(event.target.value as AccountType)}>
          {ACCOUNT_TYPES.map((item) => <option key={item} value={item}>{ACCOUNT_TYPE_LABELS[item]}</option>)}
        </Select>
      </Field>
      <Field label="Opening balance" htmlFor={`${formId}-open`}>
        <MoneyInput id={`${formId}-open`} currency={workspace.data?.currency ?? "PHP"} value={opening} onChange={(event) => setOpening(event.target.value)} />
      </Field>
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
      <Button type="button" disabled={!name.trim() || amount === null} onClick={() => void workspace.saveAccount({ name, type, openingBalance: amount ?? 0 }).then((result) => result.ok ? workspace.closeDialog() : setMessage(result.error))}>Save account</Button>
    </Dialog>
  );
}

function LimitDialog() {
  const workspace = useWorkspace();
  const data = workspace.data;
  const formId = useId();
  const [bucketId, setBucketId] = useState("");
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const [rollover, setRollover] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  if (!data) return null;
  const amount = parseMoneyInput(limit, true);
  const ready = Boolean(workspace.period) && amount !== null && amount >= 0 && (bucketId || name.trim());

  async function save() {
    if (!workspace.period || amount === null) return;
    const result = await workspace.saveNamedLimit({
      bucketId: bucketId || undefined,
      name: bucketId ? undefined : name,
      periodStart: workspace.period.start,
      limitAmount: amount,
      rolloverEnabled: rollover,
    });
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) workspace.closeDialog(); }} title="Set payday limit" description="The limit applies only to the selected payday period.">
      {workspace.period ? null : <p>Save this month’s payday, and the next one, before setting a limit.</p>}
      <Field label="Budget bucket" htmlFor={`${formId}-bucket`}>
        <Select id={`${formId}-bucket`} value={bucketId} onChange={(event) => setBucketId(event.target.value)}>
          <option value="">New bucket</option>
          {data.buckets.filter((bucket) => !bucket.archived).map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.name}</option>)}
        </Select>
      </Field>
      {bucketId ? null : (
        <Field label="New bucket name" htmlFor={`${formId}-name`}>
          <Input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
      )}
      <Field label="Limit" htmlFor={`${formId}-limit`}>
        <MoneyInput id={`${formId}-limit`} currency={data.currency} value={limit} onChange={(event) => setLimit(event.target.value)} />
      </Field>
      <Switch checked={rollover} onCheckedChange={setRollover} label="Carry unused limit into the next payday period" />
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
      <Button type="button" disabled={!ready} onClick={() => void save()}>Save limit</Button>
    </Dialog>
  );
}

type PdfImportState =
  | { step: "reading"; progress?: string }
  | { step: "password"; file: File; error: string | null }
  | { step: "ready"; label: string; parse: StatementParse; notes?: string[] }
  | { step: "error"; message: string };

const STATUS_LABEL: Record<PreviewStatus, string> = {
  ready: "Ready",
  duplicate: "Already saved, skipped",
  "needs-category": "Needs a category",
  "needs-account": "Needs an account",
};

function ImportDialog({ files: sharedFiles }: { files?: File[] }) {
  const workspace = useWorkspace();
  const data = workspace.data;
  const [shared] = useState(sharedFiles && sharedFiles.length > 0 ? sharedFiles : null);
  const sharedRead = useRef(false);
  const hasData = Boolean(data);
  useEffect(() => {
    if (!shared || !hasData || sharedRead.current) return;
    sharedRead.current = true;
    // Files shared to Kinsenas open as if picked here, once the dialog has rendered.
    void Promise.resolve().then(() => pickFiles(shared));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the shared files
  }, [shared, hasData]);
  const [parsed, setParsed] = useState<ReturnType<typeof parseCsvImport> | null>(null);
  const [pdf, setPdf] = useState<PdfImportState | null>(null);
  /* Only for opening a protected PDF in this dialog: kept in memory, cleared once the file opens. */
  const [password, setPassword] = useState("");
  const [accountId, setAccountId] = useState("");
  const [incomeCategoryId, setIncomeCategoryId] = useState("");
  const [expenseCategoryId, setExpenseCategoryId] = useState("");
  const [expenseBucketId, setExpenseBucketId] = useState("");
  const [rowChoices, setRowChoices] = useState<Record<number, RowChoice>>({});
  /* Optional date range: only rows dated from..to (both included) are imported. Empty means no limit. */
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /* Each file pick gets a number; a slower, older read that finishes late is ignored. */
  const readId = useRef(0);
  if (!data) return null;
  const workspaceData = data;
  const accounts = activeAccounts(workspaceData.accounts);
  const chosenAccountId = accountId || accounts[0]?.id || "";
  /* "Other" is always offered; when it does not exist yet it is created just before the rows are written. */
  const withOther = (kind: "income" | "expense") => {
    const active = workspaceData.categories.filter((item) => item.kind === kind && !item.archived);
    const hasOther = active.some((item) => normalizeText(item.name) === normalizeText(OTHER_CATEGORY_NAME));
    return hasOther ? active : [...active, { id: NEW_OTHER_CATEGORY, name: OTHER_CATEGORY_NAME }];
  };
  const incomeCategories = withOther("income");
  const expenseCategories = withOther("expense");
  /* After "Other" was created (say, before an import that then failed), earlier picks of the not-yet-created
     "Other" point at the real one, so the next try does not create it twice. */
  const resolveOther = (kind: "income" | "expense", id: string | null | undefined) => {
    if (id !== NEW_OTHER_CATEGORY) return id;
    const real = (kind === "income" ? incomeCategories : expenseCategories).find((item) => item.id !== NEW_OTHER_CATEGORY && normalizeText(item.name) === normalizeText(OTHER_CATEGORY_NAME));
    return real ? real.id : id;
  };
  const resolvedRows: Record<number, RowChoice> = {};
  if (pdf?.step === "ready") {
    for (const row of pdf.parse.rows) {
      const choice = rowChoices[row.line];
      if (choice) resolvedRows[row.line] = { ...choice, categoryId: choice.categoryId === undefined ? undefined : resolveOther(row.type, choice.categoryId) };
    }
  }
  const buckets = workspaceData.buckets.filter((item) => !item.archived);
  const otherAccounts = accounts.filter((account) => account.id !== chosenAccountId);
  const plan =
    pdf?.step === "ready"
      ? planStatementImport(workspaceData, pdf.parse.rows, {
          accountId: chosenAccountId,
          incomeCategoryId: resolveOther("income", incomeCategoryId || null) ?? null,
          expenseCategoryId: resolveOther("expense", expenseCategoryId || null) ?? null,
          expenseBucketId: expenseBucketId || null,
          rows: resolvedRows,
          from: fromDate || null,
          to: toDate || null,
        })
      : null;
  const rangeError = fromDate && toDate && fromDate > toDate ? "The From date is after the To date." : null;
  const csvRows = parsed?.ok ? parsed.rows.filter((row) => inDateRange(row.date, fromDate, toDate)) : [];
  const csvOutside = parsed?.ok ? parsed.rows.length - csvRows.length : 0;
  /* The file's own first and last dates, shown as a hint and used as the date pickers' limits. */
  const fileDates = (pdf?.step === "ready" ? pdf.parse.rows : parsed?.ok ? parsed.rows : []).map((row) => row.date).sort();
  const firstDate = fileDates[0] ?? "";
  const lastDate = fileDates[fileDates.length - 1] ?? "";
  const dateRangeFields = (
    <fieldset className="grid gap-3 rounded-2xl bg-surface-muted/60 p-3">
      <legend className="sr-only">Dates to import</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase">Dates to import</p>
        {fromDate || toDate ? (
          <Button type="button" variant="ghost" className="h-7 px-2 text-xs" onClick={() => { setFromDate(""); setToDate(""); }}>
            Import all dates
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From" htmlFor="import-from">
          <Input id="import-from" type="date" value={fromDate} min={firstDate || undefined} max={lastDate || undefined} onChange={(event) => setFromDate(event.target.value)} />
        </Field>
        <Field label="To" htmlFor="import-to">
          <Input id="import-to" type="date" value={toDate} min={firstDate || undefined} max={lastDate || undefined} onChange={(event) => setToDate(event.target.value)} />
        </Field>
      </div>
      {rangeError ? (
        <p role="alert" className="text-xs font-semibold text-negative">{rangeError}</p>
      ) : firstDate ? (
        <p className="text-xs text-muted-foreground">
          This file runs from {formatDisplayDate(firstDate)} to {formatDisplayDate(lastDate)}. Leave a date empty to keep that end open.
        </p>
      ) : null}
    </fieldset>
  );

  async function openPdf(file: File, pass?: string) {
    const id = ++readId.current;
    setPdf({ step: "reading" });
    try {
      const { readPdfTextItems } = await import("@/lib/pdf/read-pdf");
      const result = await readPdfTextItems(await file.arrayBuffer(), pass);
      if (id !== readId.current) return;
      if (!result.ok) {
        if (result.reason === "password" || result.reason === "wrong-password") {
          setPdf({ step: "password", file, error: result.reason === "wrong-password" ? result.message : null });
          return;
        }
        setPassword("");
        setPdf({ step: "error", message: result.message });
        return;
      }
      setPassword("");
      const format = detectStatementFormat(result.items);
      if (!format) {
        setPdf({ step: "error", message: `This PDF is not a statement layout Kinsenas reads. Accepted formats: ${ACCEPTED_FORMATS.join("; ")}.` });
        return;
      }
      setPdf({ step: "ready", label: format.label, parse: format.parse(result.items) });
    } catch {
      if (id !== readId.current) return;
      setPassword("");
      setPdf({ step: "error", message: "The PDF reader could not start. Check your connection and pick the file again." });
    }
  }

  /* Screenshots of the MariBank app's transaction list, read with on-device OCR. */
  async function openScreenshots(files: File[]) {
    const id = ++readId.current;
    setPdf({ step: "reading", progress: "Starting the screenshot reader on this device…" });
    try {
      const { readScreenshots } = await import("@/lib/ocr/read-screenshot");
      const result = await readScreenshots(files, (progress) => {
        if (id !== readId.current) return;
        const image = progress.images > 1 ? `screenshot ${progress.image} of ${progress.images}, ` : "";
        setPdf({ step: "reading", progress: `Reading ${image}part ${progress.tile} of ${progress.tiles} on this device…` });
      });
      if (id !== readId.current) return;
      if (!result.ok) {
        setPdf({ step: "error", message: result.message });
        return;
      }
      const mari = looksLikeMariApp(result.words);
      if (!mari && !looksLikeAppList(result.words)) {
        setPdf({
          step: "error",
          message: "No transactions found. Screenshots are read for the MariBank app and for other bank and e-wallet app lists (GCash, BDO and others) that show dates and amounts. Crop out anything else and try again.",
        });
        return;
      }
      const parse = mari ? parseMariAppWords(result.words) : parseAppListWords(result.words);
      const notes = [
        parse.cancelled > 0 ? `${parse.cancelled} cancelled ${parse.cancelled === 1 ? "item" : "items"} left out` : "",
        parse.overlap > 0 ? `${parse.overlap} ${parse.overlap === 1 ? "item" : "items"} seen in two screenshots counted once` : "",
      ].filter(Boolean);
      if (!mari) notes.push("read without knowing this app's layout, so check each row");
      setPdf({ step: "ready", label: mari ? MARI_APP_LABEL : APP_SCREENSHOT_LABEL, parse, notes });
    } catch {
      if (id !== readId.current) return;
      setPdf({ step: "error", message: "The screenshot reader could not start. Pick the files again." });
    }
  }

  /** Reads the files picked here or shared to Kinsenas. */
  function pickFiles(files: File[]) {
    const file = files[0];
    if (!file) return;
    const id = ++readId.current;
    setMessage(null);
    setParsed(null);
    setPdf(null);
    setPassword("");
    setRowChoices({});
    setFromDate("");
    setToDate("");
    const isImage = (item: File) => /^image\/(png|jpeg|webp)$/.test(item.type) || /\.(png|jpe?g|webp)$/i.test(item.name);
    if (files.every(isImage)) {
      void openScreenshots(files);
      return;
    }
    if (files.length > 1) {
      setPdf({ step: "error", message: "Pick one CSV or PDF file, or one or more screenshots." });
      return;
    }
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      void openPdf(file);
      return;
    }
    void file.text().then((text) => {
      if (id !== readId.current) return;
      setParsed(parseCsvImport(text, { accounts: data!.accounts, categories: data!.categories, buckets: data!.buckets }));
    });
  }

  async function confirmStatement(rows: ParsedRow[], links: TransferLink[], createOther: { income: boolean; expense: boolean }) {
    setSaving(true);
    for (const kind of ["income", "expense"] as const) {
      if (!createOther[kind]) continue;
      const created = await workspace.saveCategory(OTHER_CATEGORY_NAME, kind);
      if (!created.ok) {
        setSaving(false);
        setMessage(created.error);
        return;
      }
    }
    if (rows.length > 0) {
      const result = await workspace.importRows(rows);
      if (!result.ok) {
        setSaving(false);
        setMessage(result.error);
        return;
      }
    }
    // Linked rows turn the other half, already saved in another account, into the transfer.
    for (const [index, link] of links.entries()) {
      const converted = await workspace.saveTransaction(link.input, link.transactionId);
      if (!converted.ok) {
        setSaving(false);
        setMessage(
          `${rows.length} ${rows.length === 1 ? "row was" : "rows were"} imported and ${index} of ${links.length} transfers linked, then: ${converted.error} Import the file again to finish; saved rows are skipped.`,
        );
        return;
      }
    }
    setSaving(false);
    workspace.closeDialog();
  }

  function downloadSample() {
    const blob = new Blob([sampleCsvTemplate()], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "kinsenas-sample.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function confirm(rows: ParsedRow[]) {
    const result = await workspace.importRows(rows);
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  const needs = plan ? plan.missing.income + plan.missing.expense + plan.missing.transfer : 0;
  const toneFor = (row: { transfer: boolean; type: "income" | "expense" }) =>
    row.transfer ? "text-foreground" : row.type === "income" ? "text-positive" : "text-foreground";
  const rowSelect = "h-10 text-base sm:h-9 sm:text-[13px]";
  const statusText = (row: PreviewRow) => {
    if (row.linked) return "Ready · linked transfer";
    if (row.status === "duplicate" && row.pair?.kind === "saved-transfer") return `Already saved as a transfer with ${row.pair.account}`;
    if (row.status === "ready" && row.rule) return `Ready · rule “${row.rule}”`;
    if (row.status === "ready" && row.suggested) return "Ready · earlier payee";
    return STATUS_LABEL[row.status];
  };
  const total = plan ? plan.rows.length + plan.links.length : 0;

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) workspace.closeDialog(); }}
      title="Import transactions"
      description="Kinsenas CSV, a MariBank, BDO or GCash PDF, or MariBank app screenshots. Read on this device; nothing is saved until you confirm."
    >
      <div className="grid gap-3 rounded-2xl border border-dashed border-border-strong bg-surface-muted/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="csv-file">CSV, PDF or screenshots</Label>
          <Button type="button" variant="ghost" className="h-8 px-2 text-xs" onClick={downloadSample}>Download sample CSV</Button>
        </div>
        <Input
          id="csv-file"
          type="file"
          accept=".csv,text/csv,.pdf,application/pdf,image/png,image/jpeg,image/webp"
          multiple
          className="h-auto cursor-pointer py-2 file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-primary-soft file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-primary"
          onChange={(event) => pickFiles(Array.from(event.target.files ?? []))}
        />
        {shared ? <p className="text-xs text-muted-foreground">Shared to Kinsenas: {shared.map((file) => file.name).join(", ")}</p> : null}
        {parsed ? <Badge tone="accent" className="w-fit">Kinsenas CSV</Badge> : null}
        {pdf?.step === "ready" ? <Badge tone="accent" className="w-fit">{pdf.label}</Badge> : null}
        {pdf?.step === "ready" && pdf.notes && pdf.notes.length > 0 ? <p className="text-xs text-muted-foreground">{pdf.notes.join(" · ")}.</p> : null}
        {pdf?.step === "reading" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
            {pdf.progress ?? "Reading the PDF on this device…"}
          </p>
        ) : null}
        {pdf?.step === "error" ? <p role="alert" className="rounded-xl bg-negative-soft px-3 py-2 text-sm text-negative">{pdf.message}</p> : null}
      </div>
      {pdf?.step === "password" ? (
        <form
          className="grid gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card"
          onSubmit={(event) => {
            event.preventDefault();
            if (password) void openPdf(pdf.file, password);
          }}
        >
          <Field label="PDF password" htmlFor="pdf-password" hint="Used only to open this file now. It is not saved.">
            <Input id="pdf-password" type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
          {pdf.error ? <p role="alert" className="text-sm text-destructive">{pdf.error}</p> : null}
          <Button type="submit" disabled={!password}>Open PDF</Button>
        </form>
      ) : null}
      {pdf?.step === "ready" && plan ? (
        <div className="grid gap-4">
          {dateRangeFields}
          {accounts.length === 0 ? (
            <p role="alert" className="rounded-xl bg-negative-soft px-3 py-2 text-sm text-negative">Add an account first. The statement rows go into one of your accounts.</p>
          ) : (
            <Field label="Import into account" htmlFor="import-account">
              <Select
                id="import-account"
                value={chosenAccountId}
                onChange={(event) => {
                  const next = event.target.value;
                  setAccountId(next);
                  // A transfer row that pointed at the account now being imported into needs a new other account.
                  setRowChoices((current) => {
                    const updated: Record<number, RowChoice> = {};
                    for (const [line, choice] of Object.entries(current)) {
                      updated[Number(line)] = choice.otherAccountId === next ? { ...choice, otherAccountId: null } : choice;
                    }
                    return updated;
                  });
                }}
              >
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </Select>
            </Field>
          )}
          <fieldset className="grid gap-3 rounded-2xl bg-surface-muted/60 p-3">
            <legend className="sr-only">Defaults for new payees</legend>
            <p className="text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase">Defaults for new payees</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Income category" htmlFor="import-income-category">
                <Select id="import-income-category" value={incomeCategoryId} onChange={(event) => setIncomeCategoryId(event.target.value)}>
                  <option value="">Choose…</option>
                  {incomeCategories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </Field>
              <Field label="Expense category" htmlFor="import-expense-category">
                <Select id="import-expense-category" value={expenseCategoryId} onChange={(event) => setExpenseCategoryId(event.target.value)}>
                  <option value="">Choose…</option>
                  {expenseCategories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </Field>
              <Field label="Expense bucket" htmlFor="import-expense-bucket">
                <Select id="import-expense-bucket" value={expenseBucketId} onChange={(event) => setExpenseBucketId(event.target.value)}>
                  <option value="">Choose…</option>
                  {buckets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </Field>
            </div>
          </fieldset>
          <div className="grid gap-2">
            <div className="flex flex-wrap gap-1.5" role="status">
              <Badge tone="positive">{plan.rows.length} ready</Badge>
              {plan.links.length > 0 ? <Badge tone="accent">{plan.links.length} linked {plan.links.length === 1 ? "transfer" : "transfers"}</Badge> : null}
              {plan.outside > 0 ? <Badge>{plan.outside} outside the dates</Badge> : null}
              {plan.duplicates > 0 ? <Badge>{plan.duplicates} already saved</Badge> : null}
              {plan.missing.income + plan.missing.expense > 0 ? <Badge tone="warning">{plan.missing.income + plan.missing.expense} need a category</Badge> : null}
              {plan.missing.transfer > 0 ? <Badge tone="warning">{plan.missing.transfer} need an account</Badge> : null}
              {pdf.parse.errors.length > 0 ? <Badge tone="negative">{pdf.parse.errors.length} unreadable</Badge> : null}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Known payees keep their category; the defaults fill the rest. Set a row&apos;s type to a transfer to move money to or from another account. Rows already saved are skipped. When the same amount moved the other way in another account within 3 days, the row is linked to it as one transfer.
            </p>
          </div>
          {pdf.parse.errors.length > 0 ? (
            <ul role="alert" className="grid gap-1 rounded-xl bg-negative-soft px-3 py-2 text-sm text-negative">
              {pdf.parse.errors.map((error) => <li key={error.line}>Line {error.line}: {error.message}</li>)}
            </ul>
          ) : null}
          <ul aria-label="Statement rows" className="grid gap-2 rounded-2xl border border-border bg-surface-muted/40 p-2 sm:max-h-[26rem] sm:overflow-y-auto sm:overscroll-contain">
            {plan.preview.map((row) => {
              const duplicate = row.status === "duplicate";
              const missing = row.status === "needs-category" || row.status === "needs-account";
              const setChoice = (choice: RowChoice) =>
                setRowChoices((current) => ({ ...current, [row.line]: { ...current[row.line], ...choice } }));
              const label = `${row.payee} on ${row.date}`;
              return (
                <li
                  key={row.line}
                  className={cn(
                    "grid gap-2.5 rounded-xl border bg-surface p-3 shadow-card",
                    missing || (row.check && !duplicate) ? "border-warning/50" : "border-border",
                    duplicate && "opacity-60 shadow-none",
                  )}
                >
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="grid min-w-0 gap-0.5">
                      <p className={cn("truncate text-sm font-semibold", duplicate && "line-through")} title={row.note}>{row.payee}</p>
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="amount">{formatDisplayDate(row.date)}</span>
                        <span aria-hidden="true">·</span>
                        <span className={cn(missing && "font-semibold text-warning", row.status === "ready" && "text-positive")}>
                          {statusText(row)}
                        </span>
                      </p>
                      {row.check && !duplicate ? <p className="text-xs font-semibold text-warning">{row.check}</p> : null}
                    </div>
                    <p className={cn("amount shrink-0 text-sm font-bold", toneFor(row))}>
                      {row.type === "income" && !row.transfer ? "+" : row.type === "expense" && !row.transfer ? "−" : ""}
                      {formatMoney(row.amount, workspaceData.currency)}
                    </p>
                  </div>
                  {duplicate ? null : (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1fr)]">
                      <Select
                        aria-label={`Type for ${label}`}
                        className={cn(rowSelect, "col-span-2 sm:col-span-1")}
                        value={row.linked ? "link" : row.transfer ? "transfer" : row.type}
                        onChange={(event) => {
                          const value = event.target.value;
                          setChoice({ link: value === "link", transfer: value === "transfer" });
                        }}
                      >
                        <option value={row.type}>{row.type === "income" ? "Income" : "Expense"}</option>
                        {row.pair?.kind === "opposite" ? (
                          <option value="link">Linked transfer</option>
                        ) : null}
                        <option value="transfer">{row.type === "expense" ? "Transfer out" : "Transfer in"}</option>
                      </Select>
                      {row.linked && row.pair ? (
                        <p className="col-span-2 flex items-start gap-2 rounded-lg bg-primary-soft px-3 py-2 text-xs leading-relaxed text-primary">
                          <ArrowLeftRight aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                          <span>
                            Matches the {formatMoney(row.pair.amount, workspaceData.currency)} {row.pair.type} in {row.pair.account} on {formatDisplayDate(row.pair.date)}. Importing turns it into this transfer, so nothing is added twice.
                          </span>
                        </p>
                      ) : row.transfer ? (
                        <>
                          <Select
                            aria-label={`${row.type === "expense" ? "Transfer to account" : "Transfer from account"} for ${label}`}
                            className={cn(rowSelect, "col-span-2", !row.otherAccount && "border-warning")}
                            value={row.otherAccount ? (row.otherAccountId ?? "") : ""}
                            onChange={(event) => setChoice({ otherAccountId: event.target.value || null })}
                          >
                            <option value="">{row.type === "expense" ? "To account…" : "From account…"}</option>
                            {otherAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                          </Select>
                        </>
                      ) : (
                        <>
                          <Select
                            aria-label={`${row.type === "income" ? "Income" : "Expense"} category for ${label}`}
                            className={cn(rowSelect, !row.category && "border-warning")}
                            value={row.categoryId ?? ""}
                            onChange={(event) => setChoice({ categoryId: event.target.value || null })}
                          >
                            <option value="">Category…</option>
                            {(row.type === "income" ? incomeCategories : expenseCategories).map((item) => (
                              <option key={item.id} value={item.id}>{item.name}</option>
                            ))}
                          </Select>
                          <Select
                            aria-label={`Budget bucket for ${label}`}
                            className={cn(rowSelect, row.type === "expense" && !row.bucket && "border-warning")}
                            value={row.type === "expense" ? (row.bucketId ?? "") : ""}
                            disabled={row.type === "income"}
                            onChange={(event) => setChoice({ bucketId: event.target.value || null })}
                          >
                            <option value="">{row.type === "income" ? "No bucket" : "Bucket…"}</option>
                            {row.type === "expense" ? buckets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>) : null}
                          </Select>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {message ? <p role="alert" className="rounded-xl bg-negative-soft px-3 py-2 text-sm text-negative">{message}</p> : null}
          <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-raised/95 px-5 py-3 backdrop-blur md:-mx-6 md:-mb-6 md:px-6">
            <p className="text-xs text-muted-foreground">{needs > 0 ? `Pick ${needs} more to continue` : plan.links.length > 0 ? `${plan.rows.length} added · ${plan.links.length} linked` : `${plan.rows.length} will be added`}</p>
            <Button
              type="button"
              disabled={saving || total === 0 || needs > 0 || Boolean(rangeError)}
              onClick={() => void confirmStatement(plan.rows, plan.links, plan.createOther)}
            >
              {saving ? "Importing…" : `Import ${total} ${total === 1 ? "row" : "rows"}`}
            </Button>
          </div>
        </div>
      ) : null}
      {parsed && !parsed.ok ? (
        <ul role="alert" className="grid gap-1 rounded-xl bg-negative-soft px-3 py-2 text-sm text-negative">
          {parsed.errors.map((error) => <li key={`${error.row}-${error.message}`}>Row {error.row}: {error.message}</li>)}
          <li>No rows were written.</li>
        </ul>
      ) : null}
      {parsed?.ok ? dateRangeFields : null}
      {parsed?.ok && !rangeError ? (
        <p className={cn("rounded-xl px-3 py-2 text-sm", csvRows.length > 0 ? "bg-positive-soft text-positive" : "bg-surface-muted text-muted-foreground")}>
          {csvRows.length} {csvRows.length === 1 ? "row is" : "rows are"} ready{csvOutside > 0 ? `, ${csvOutside} outside the dates left out` : ""}. Confirm to write them.
        </p>
      ) : null}
      {message && pdf?.step !== "ready" ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
      {pdf ? null : (
        <Button type="button" disabled={!parsed?.ok || csvRows.length === 0 || Boolean(rangeError)} onClick={() => { if (parsed?.ok) void confirm(csvRows); }}>
          Confirm import
        </Button>
      )}
    </Dialog>
  );
}

function BillDialog({ billId, draft }: { billId?: string; draft?: BillDraft }) {
  const workspace = useWorkspace();
  const data = workspace.data;
  // A new bill may start from a draft (a detected subscription); it is still only saved from this form.
  const stored = billId ? data?.bills.find((bill) => bill.id === billId) : undefined;
  const existing = stored ?? (draft ? { ...draft, endAfter: null, endDate: null, every: 1, principal: null } : undefined);
  const formId = useId();
  const today = todayISO();
  const [name, setName] = useState(existing?.name ?? "");
  const [amount, setAmount] = useState(existing ? String(existing.expectedAmount) : "");
  const [due, setDue] = useState(existing?.firstDueDate ?? today);
  const [unit, setUnit] = useState<BillUnit>(existing?.unit ?? "month");
  const [every, setEvery] = useState(String(existing?.every ?? 1));
  const [endMode, setEndMode] = useState<"never" | "count" | "date">(
    existing?.endAfter ? "count" : existing?.endDate ? "date" : "never",
  );
  const [endAfter, setEndAfter] = useState(String(existing?.endAfter ?? 12));
  const [endDate, setEndDate] = useState(existing?.endDate ?? "");
  const [accountId, setAccountId] = useState(existing?.accountId ?? "");
  const [categoryId, setCategoryId] = useState(existing?.categoryId ?? "");
  const [bucketId, setBucketId] = useState(existing?.bucketId ?? "");
  const [isDebt, setIsDebt] = useState(existing?.principal != null);
  const [principal, setPrincipal] = useState(existing?.principal != null ? String(existing.principal) : "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!data) return null;

  const parsed = parseMoneyInput(amount);
  const parsedPrincipal = isDebt ? parseMoneyInput(principal) : null;
  const principalProblem = isDebt && (parsedPrincipal === null || parsedPrincipal <= 0) ? "Enter the amount owed." : null;
  const schedule = {
    firstDueDate: due,
    unit,
    every: unit === "once" ? 1 : Number(every),
    endAfter: unit !== "once" && endMode === "count" ? Number(endAfter) : null,
    endDate: unit !== "once" && endMode === "date" ? endDate || "" : null,
  };
  const scheduleProblem = unit !== "once" && endMode === "date" && !endDate ? "Enter an end date." : scheduleError({ ...schedule, endDate: schedule.endDate || null });
  const ready = Boolean(name.trim()) && parsed !== null && !scheduleProblem && !principalProblem;
  const cleanSchedule = { ...schedule, endDate: schedule.endDate || null };
  const preview = ready ? nextOccurrences(cleanSchedule, due > today ? due : today, 3) : [];
  const final = ready ? finalOccurrence(cleanSchedule) : null;
  const handled = stored
    ? data.billPayments.filter((payment) => payment.billId === stored.id).sort((a, b) => b.occurrenceDate.localeCompare(a.occurrenceDate)).slice(0, 6)
    : [];
  const unitLabel = unit === "once" ? null : BILL_UNIT_LABELS[unit];

  async function save() {
    if (parsed === null) return;
    const result = await workspace.saveBill({
      id: stored?.id,
      name,
      expectedAmount: parsed,
      ...cleanSchedule,
      accountId: accountId || null,
      categoryId: categoryId || null,
      bucketId: bucketId || null,
      principal: isDebt ? parsedPrincipal : null,
    });
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) workspace.closeDialog(); }}
      title={stored ? "Edit bill" : "Add bill"}
      description="Monthly and yearly due dates move to the last day of a short month."
    >
      <Field label="Name" htmlFor={`${formId}-name`}><Input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="Amount" htmlFor={`${formId}-amount`}><MoneyInput id={`${formId}-amount`} currency={data.currency} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      <Checkbox id={`${formId}-debt`} checked={isDebt} onCheckedChange={setIsDebt} label="This is a debt or installment" />
      {isDebt ? (
        <Field label="Amount owed" htmlFor={`${formId}-principal`} hint="The total still to repay. Each linked payment lowers the balance; at zero the bill is paid off.">
          <MoneyInput id={`${formId}-principal`} currency={data.currency} value={principal} onChange={(event) => setPrincipal(event.target.value)} />
        </Field>
      ) : null}
      <Field label="First due date" htmlFor={`${formId}-due`}><Input id={`${formId}-due`} type="date" value={due} onChange={(event) => setDue(event.target.value)} /></Field>
      <Field label="Repeats" htmlFor={`${formId}-unit`}>
        <Select id={`${formId}-unit`} value={unit} onChange={(event) => setUnit(event.target.value as BillUnit)}>
          <option value="once">One time only</option>
          <option value="week">By week</option>
          <option value="month">By month</option>
          <option value="year">By year</option>
        </Select>
      </Field>
      {unitLabel ? (
        <>
          <Field label={`Every how many ${unitLabel.many}`} htmlFor={`${formId}-every`} hint={`1 = every ${unitLabel.one}, 2 = every other ${unitLabel.one}.`}>
            <Input id={`${formId}-every`} type="number" inputMode="numeric" min={1} max={BILL_MAX_EVERY} step={1} value={every} onChange={(event) => setEvery(event.target.value)} />
          </Field>
          <Field label="Ends" htmlFor={`${formId}-end`}>
            <Select id={`${formId}-end`} value={endMode} onChange={(event) => setEndMode(event.target.value as typeof endMode)}>
              <option value="never">Never</option>
              <option value="count">After a number of payments</option>
              <option value="date">On a date</option>
            </Select>
          </Field>
          {endMode === "count" ? (
            <Field label="Number of payments" htmlFor={`${formId}-count`} hint="For example 12 for a one-year installment paid monthly.">
              <Input id={`${formId}-count`} type="number" inputMode="numeric" min={1} max={BILL_MAX_PAYMENTS} step={1} value={endAfter} onChange={(event) => setEndAfter(event.target.value)} />
            </Field>
          ) : null}
          {endMode === "date" ? (
            <Field label="Last possible due date" htmlFor={`${formId}-end-date`}>
              <Input id={`${formId}-end-date`} type="date" min={due} value={endDate} onChange={(event) => setEndDate(event.target.value)} />
            </Field>
          ) : null}
        </>
      ) : null}
      {ready ? (
        <div className="grid gap-1 rounded-lg border border-border p-3 text-sm">
          <p className="font-medium">{describeSchedule(cleanSchedule)}</p>
          <p className="text-muted-foreground">
            {preview.length > 0 ? `Next: ${preview.map(formatDisplayDate).join(", ")}` : "No due dates from today on."}
            {final && unit !== "once" ? ` · Final: ${formatDisplayDate(final)}` : ""}
          </p>
        </div>
      ) : scheduleProblem ? <p className="text-sm text-muted-foreground">{scheduleProblem}</p> : null}
      <details className="rounded-lg border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">Paid from (optional)</summary>
        <p className="mt-1 text-xs text-muted-foreground">Filled in when you record a payment for this bill.</p>
        <div className="mt-2 grid gap-3">
          <Field label="Account" htmlFor={`${formId}-account`}>
            <Select id={`${formId}-account`} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">No default</option>
              {choices(data.accounts, accountId).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </Select>
          </Field>
          <Field label="Expense category" htmlFor={`${formId}-category`}>
            <Select id={`${formId}-category`} value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">No default</option>
              {choices(categoriesOf(data.categories, "expense"), categoryId).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </Select>
          </Field>
          <Field label="Budget bucket" htmlFor={`${formId}-bucket`}>
            <Select id={`${formId}-bucket`} value={bucketId} onChange={(event) => setBucketId(event.target.value)}>
              <option value="">No default</option>
              {choices(data.buckets, bucketId).map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.name}</option>)}
            </Select>
          </Field>
        </div>
      </details>
      {handled.length > 0 ? (
        <div className="grid gap-1">
          <h3 className="text-sm font-medium">Recent paid and skipped</h3>
          <ul className="grid gap-1">
            {handled.map((payment) => (
              <li key={payment.id} className="flex items-center justify-between gap-2 text-sm">
                <span>{formatDisplayDate(payment.occurrenceDate)} · {payment.status === "paid" ? "Paid" : payment.status === "settled" ? "Marked fully paid" : "Skipped"}</span>
                <Button type="button" variant="ghost" aria-label={`Undo ${payment.status} for ${formatDisplayDate(payment.occurrenceDate)}`} onClick={() => void workspace.removeBillPayment(payment.id).then((result) => { if (!result.ok) setMessage(result.error); })}>
                  <Undo2 aria-hidden="true" /> Undo
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Undo keeps the expense in your transactions.</p>
        </div>
      ) : null}
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!ready} onClick={() => void save()}>Save bill</Button>
        {stored ? <Button type="button" variant="destructive" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden="true" /> Delete</Button> : null}
      </div>
      {confirmDelete && stored ? (
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <p>Delete {stored.name}? Its paid and skipped marks go too. Expenses already recorded stay in your transactions.</p>
          <Button type="button" variant="destructive" onClick={() => void workspace.deleteBill(stored.id).then((result) => result.ok ? workspace.closeDialog() : setMessage(result.error))}><Trash2 aria-hidden="true" /> Confirm delete</Button>
        </div>
      ) : null}
    </Dialog>
  );
}

/** "About ₱2,000 per payday for 6 paydays": what a target date asks for, while the goal is edited. */
function goalHint(data: { paydays: string[]; currency: string } | null, target: number | null, saved: number | null, date: string): string | undefined {
  if (!data || target === null || saved === null || !isValidISODate(date)) return undefined;
  const today = todayISO();
  const remaining = roundMoney(target - saved);
  if (remaining <= 0) return "Already reached.";
  if (date < today) return "This date has passed.";
  const paydays = paydaysUntil(data.paydays, today, date);
  return `About ${formatMoney(roundMoney(remaining / paydays), data.currency)} per payday for ${paydays} ${paydays === 1 ? "payday" : "paydays"}.`;
}

function GoalDialog({ goalId }: { goalId?: string }) {
  const workspace = useWorkspace();
  const existing = workspace.data?.goals.find((goal) => goal.id === goalId);
  const formId = useId();
  const [name, setName] = useState(existing?.name ?? "");
  const [target, setTarget] = useState(existing ? String(existing.targetAmount) : "");
  const [saved, setSaved] = useState(existing ? String(existing.savedAmount) : "0");
  const [targetDate, setTargetDate] = useState(existing?.targetDate ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const targetAmount = parseMoneyInput(target);
  const savedAmount = parseMoneyInput(saved, true);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) workspace.closeDialog(); }} title={existing ? "Edit savings goal" : "Add savings goal"} description="Progress is the amount saved divided by the target.">
      <Field label="Name" htmlFor={`${formId}-name`}><Input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="Target" htmlFor={`${formId}-target`}><MoneyInput id={`${formId}-target`} currency={workspace.data?.currency ?? "PHP"} value={target} onChange={(event) => setTarget(event.target.value)} /></Field>
      <Field label="Saved" htmlFor={`${formId}-saved`}><MoneyInput id={`${formId}-saved`} currency={workspace.data?.currency ?? "PHP"} value={saved} onChange={(event) => setSaved(event.target.value)} /></Field>
      <Field label="Target date" htmlFor={`${formId}-date`} hint={goalHint(workspace.data, targetAmount, savedAmount, targetDate)}><Input id={`${formId}-date`} type="date" value={targetDate} onChange={(event) => setTargetDate(event.target.value)} /></Field>
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
      <Button type="button" disabled={!name.trim() || targetAmount === null || savedAmount === null} onClick={() => void workspace.saveGoal({ id: existing?.id, name, targetAmount: targetAmount ?? 0, savedAmount: savedAmount ?? 0, targetDate: targetDate || null }).then((result) => result.ok ? workspace.closeDialog() : setMessage(result.error))}>Save goal</Button>
    </Dialog>
  );
}

function LinkBillDialog({ billId, occurrenceDate }: { billId: string; occurrenceDate: string }) {
  const workspace = useWorkspace();
  const data = workspace.data;
  const bill = data?.bills.find((item) => item.id === billId);
  const formId = useId();
  const activeId = <T extends { id: string; archived: boolean }>(items: T[] | undefined, wanted: string | null | undefined) =>
    wanted && items?.some((item) => item.id === wanted && !item.archived) ? wanted : "";
  const info = bill && data ? occurrenceInfo(bill, occurrenceDate, data) : null;
  const left = info ? roundMoney(Math.max(0, info.expected - info.paid)) : 0;
  const [transactionId, setTransactionId] = useState("");
  const [amount, setAmount] = useState(bill ? String(info && info.paid > 0 ? left : bill.expectedAmount) : "");
  const [date, setDate] = useState(todayISO());
  const [accountId, setAccountId] = useState(activeId(data?.accounts, bill?.accountId));
  const [categoryId, setCategoryId] = useState(activeId(data?.categories.filter((item) => item.kind === "expense"), bill?.categoryId));
  const [bucketId, setBucketId] = useState(activeId(data?.buckets, bill?.bucketId));
  const [payee, setPayee] = useState(bill?.name ?? "");
  const [message, setMessage] = useState<string | null>(null);
  if (!data) return null;
  const workspaceData = data;

  // Expenses near the due date that do not already pay a bill, closest date and amount first.
  const linked = new Set(workspaceData.billPayments.map((payment) => payment.transactionId).filter(Boolean));
  const candidates = workspaceData.transactions
    .filter((item) => item.type === "expense" && !linked.has(item.id) && Math.abs(diffDays(item.date, occurrenceDate)) <= 31)
    .sort((a, b) => {
      const byDate = Math.abs(diffDays(a.date, occurrenceDate)) - Math.abs(diffDays(b.date, occurrenceDate));
      if (byDate !== 0) return byDate;
      const expected = bill?.expectedAmount ?? 0;
      return Math.abs(a.amount - expected) - Math.abs(b.amount - expected);
    });

  function periodStartOrMessage(): string | null {
    const missing = missingPaydayMessage(workspaceData.paydays, occurrenceDate);
    if (missing) {
      setMessage(missing);
      return null;
    }
    const start = periodContaining(workspaceData.paydays, occurrenceDate)?.start ?? null;
    if (!start) setMessage("Save the paydays around this due date before recording a payment.");
    return start;
  }

  async function linkExisting() {
    const periodStart = periodStartOrMessage();
    if (!periodStart) return;
    const result = await workspace.linkBillPayment({ billId, occurrenceDate, transactionId, periodStart });
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  async function createAndLink() {
    const periodStart = periodStartOrMessage();
    const parsed = parseMoneyInput(amount);
    if (!periodStart || parsed === null) return;
    const result = await workspace.payBill({
      billId,
      occurrenceDate,
      periodStart,
      expense: { type: "expense", amount: parsed, date, accountId, categoryId, bucketId, payee, splits: [] },
    });
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  async function skip() {
    const result = await workspace.skipBillOccurrence({ billId, occurrenceDate });
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  async function settle() {
    const result = await workspace.settleBillOccurrence({ billId, occurrenceDate });
    if (result.ok) workspace.closeDialog();
    else setMessage(result.error);
  }

  const paidRows = (info?.rows ?? []).filter((row) => row.status === "paid");

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) workspace.closeDialog(); }}
      title={`Pay ${bill?.name ?? "bill"} due ${formatDisplayDate(occurrenceDate)}`}
      description="The payment counts in the payday period that contains the due date. The expense can use a different date."
    >
      {info && paidRows.length > 0 ? (
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <p className="amount text-sm font-medium">{formatMoney(info.paid, workspaceData.currency)} of {formatMoney(info.expected, workspaceData.currency)} paid</p>
          <ul className="grid gap-1">
            {paidRows.map((row) => {
              const expense = workspaceData.transactions.find((item) => item.id === row.transactionId);
              return (
                <li key={row.id} className="flex items-center justify-between gap-2 text-sm">
                  <span className="amount">{expense ? `${formatDisplayDate(expense.date)} · ${formatMoney(expense.amount, workspaceData.currency)}` : "Linked expense"}</span>
                  <Button type="button" variant="ghost" aria-label={`Unlink payment${expense ? ` of ${formatMoney(expense.amount, workspaceData.currency)}` : ""}`} onClick={() => void workspace.removeBillPayment(row.id).then((result) => { if (!result.ok) setMessage(result.error); })}>
                    <Undo2 aria-hidden="true" /> Unlink
                  </Button>
                </li>
              );
            })}
          </ul>
          {info.state === "partly" ? (
            <>
              <Button type="button" variant="outline" onClick={() => void settle()}>Mark as fully paid</Button>
              <p className="text-xs text-muted-foreground">Closes this due date at {formatMoney(info.paid, workspaceData.currency)}, for a bill that was paid short. Or add another expense below.</p>
            </>
          ) : null}
        </div>
      ) : null}
      <Field label="Existing expense" htmlFor={`${formId}-existing`} hint="Unlinked expenses within a month of the due date.">
        <Select id={`${formId}-existing`} value={transactionId} onChange={(event) => setTransactionId(event.target.value)}>
          <option value="">Record a new expense</option>
          {candidates.map((item) => (
            <option key={item.id} value={item.id}>{formatDisplayDate(item.date)} · {item.payee || "Expense"} · {formatMoney(item.amount, workspaceData.currency)}</option>
          ))}
        </Select>
      </Field>
      {transactionId ? <Button type="button" onClick={() => void linkExisting()}>Link selected expense</Button> : (
        <>
          <Field label="Amount" htmlFor={`${formId}-amount`}><MoneyInput id={`${formId}-amount`} currency={workspaceData.currency} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="Date paid" htmlFor={`${formId}-date`}><Input id={`${formId}-date`} type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="Account" htmlFor={`${formId}-account`}>
            <Select id={`${formId}-account`} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">Choose an account</option>
              {activeAccounts(workspaceData.accounts).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </Select>
          </Field>
          <Field label="Expense category" htmlFor={`${formId}-category`}>
            <Select id={`${formId}-category`} value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">Choose a category</option>
              {categoriesOf(workspaceData.categories, "expense").filter((item) => !item.archived).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>
          </Field>
          <Field label="Budget bucket" htmlFor={`${formId}-bucket`}>
            <Select id={`${formId}-bucket`} value={bucketId} onChange={(event) => setBucketId(event.target.value)}>
              <option value="">Choose a budget bucket</option>
              {workspaceData.buckets.filter((item) => !item.archived).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>
          </Field>
          <Field label="Payee" htmlFor={`${formId}-payee`}><Input id={`${formId}-payee`} value={payee} onChange={(event) => setPayee(event.target.value)} /></Field>
          <Button type="button" disabled={!parseMoneyInput(amount) || !accountId || !categoryId || !bucketId || !isValidISODate(date)} onClick={() => void createAndLink()}>{paidRows.length > 0 ? "Save expense and add payment" : "Save expense and mark paid"}</Button>
        </>
      )}
      {paidRows.length > 0 ? null : <div className="grid gap-1 border-t border-border pt-3">
        <Button type="button" variant="outline" onClick={() => void skip()}><SkipForward aria-hidden="true" /> Skip this due date</Button>
        <p className="text-xs text-muted-foreground">For a due date you do not owe, such as a waived month. It leaves the overdue list without an expense.</p>
      </div>}
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
    </Dialog>
  );
}

export const CURRENCY_OPTIONS = CURRENCIES;
