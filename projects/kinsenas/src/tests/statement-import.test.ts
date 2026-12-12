import { describe, expect, it } from "vitest";
import { parseCsvImport } from "../lib/domain/csv";
import { groupLines, rebuildTable, type PdfTextItem } from "../lib/domain/pdf-table";
import { detectStatementFormat, parseStatementAmount, STATEMENT_FORMATS, type StatementRow } from "../lib/domain/statement-formats";
import { inDateRange, NEW_OTHER_CATEGORY, planStatementImport } from "../lib/domain/statement-import";
import { saveTransaction } from "../lib/domain/mutate";
import { emptyWorkspace, type Transaction, type WorkspaceData } from "../lib/domain/types";

/* Every value below is made up. The shapes follow the three statement layouts; no real statement rows. */

/** One text item; width is estimated from the text so tests stay short. */
function t(page: number, x: number, y: number, str: string, width = str.length * 4.4): PdfTextItem {
  return { page, x, y, str, width };
}

const format = (id: string) => STATEMENT_FORMATS.find((item) => item.id === id)!;

/* ---------------------------------------------------------------------------------------------- */
/* MariBank-style: description line above and below the date, separate outgoing/incoming columns. */
/* ---------------------------------------------------------------------------------------------- */

function mariHeader(page: number, y: number): PdfTextItem[] {
  return [t(page, 48.5, y, "DATE", 19.8), t(page, 168.6, y, "TRANSACTION", 53.9), t(page, 364.4, y, "OUTGOING", 39.7), t(page, 406.1, y, "(PHP)", 18.6), t(page, 485.3, y, "INCOMING", 38.9), t(page, 526.2, y, "(PHP)", 18.6)];
}

/** A row the way the statement prints it: payee 6.5pt above the date line, kind 7pt below. Amounts are right-aligned. */
function mariRow(page: number, y: number, date: string, payee: string, kind: string, amount: string, side: "out" | "in"): PdfTextItem[] {
  const width = amount.length * 4.4;
  const right = side === "out" ? 424.7 : 544.8;
  return [t(page, 169.1, y - 6.5, payee), t(page, 48.5, y, date, 30.6), t(page, right - width, y, amount, width), t(page, 169.1, y + 7.1, kind)];
}

const mariItems: PdfTextItem[] = [
  t(1, 455.9, 40.3, "BANK STATEMENT"),
  t(1, 231.7, 224.2, "01 MAR 2026 to 31 MAR 2026"),
  // Account summary above the table: has amounts but must not become rows.
  t(1, 48.5, 254.4, "ACCOUNT"), t(1, 146.5, 254.4, "STARTING BALANCE"), t(1, 476.9, 254.4, "ENDING BALANCE"),
  t(1, 48.5, 294.7, "SAVINGS"), t(1, 183.8, 294.7, "1,000.00"), t(1, 505.3, 294.7, "2,000.00"),
  t(1, 473.3, 326.2, "TOTAL: 2,000.00"),
  ...mariHeader(1, 404.8),
  // Monthly interest printed with the month only.
  ...mariRow(1, 438.6, "MAR", "Interest", "Net Interest", "1.25", "in"),
  ...mariRow(1, 479.1, "02 MAR", "Sample Grocer", "Card Payment", "1,234.50", "out"),
  // A payee long enough to wrap onto a second line above the kind.
  t(1, 169.1, 513.1, "Alexandra Bettina Dela"), t(1, 169.1, 519.6, "Cruz Example"), t(1, 48.5, 519.6, "03 MAR", 30.6), t(1, 505.3, 519.6, "5,000.00", 39.5), t(1, 169.1, 526.7, "Transfer"),
  t(1, 492.8, 799.8, "page"), t(1, 522.1, 799.8, "1"), t(1, 531.8, 799.8, "of"), t(1, 545.8, 799.8, "3"),
  // Page 2 repeats the page heading and the table header.
  t(2, 455.9, 40.3, "BANK STATEMENT"),
  ...mariHeader(2, 115.4),
  ...mariRow(2, 149.1, "04 MAR", "Sample Grocer", "Card Payment", "50.00", "out"),
  // A bad row: an amount in both columns.
  t(2, 169.1, 183.1, "Broken Row"), t(2, 48.5, 189.6, "05 MAR", 30.6), t(2, 390.3, 189.6, "10.00", 22), t(2, 522.2, 189.6, "10.00", 22), t(2, 169.1, 196.8, "Transfer"),
  t(2, 492.8, 799.8, "page 2 of 3"),
  // Page 3: the interest table that follows must not be read as transactions.
  t(3, 178.9, 568.1, "SAVINGS - INTEREST & TAX DETAILS*"),
  t(3, 48.5, 598.8, "DATE"), t(3, 135.4, 598.8, "PREVIOUS DAY BALANCE"), t(3, 278.9, 598.8, "GROSS INTEREST"),
  t(3, 48.5, 635.1, "01 MAR", 30.6), t(3, 189.5, 635.1, "1,000.00"), t(3, 326.8, 635.1, "0.09"),
];

describe("pdf table rebuild", () => {
  it("groups items into lines by y and orders them by x", () => {
    const lines = groupLines([t(1, 200, 10.4, "b"), t(1, 100, 10, "a"), t(1, 100, 30, "c"), t(2, 100, 5, "d")]);
    expect(lines.map((line) => line.text)).toEqual(["a b", "c", "d"]);
  });

  it("joins description lines above and below the date and skips summary, footer and the next table", () => {
    const table = rebuildTable(mariItems, format("maribank").layout);
    expect(table.headerFound).toBe(true);
    expect(table.rows.map((row) => row.cells.date)).toEqual([["MAR"], ["02 MAR"], ["03 MAR"], ["04 MAR"], ["05 MAR"]]);
    expect(table.rows[1].cells.description).toEqual(["Sample Grocer", "Card Payment"]);
    expect(table.rows[1].cells.out).toEqual(["1,234.50"]);
    expect(table.rows[2].cells.description).toEqual(["Alexandra Bettina Dela", "Cruz Example", "Transfer"]);
    expect(table.rows[2].cells.in).toEqual(["5,000.00"]);
  });
});

describe("MariBank statement", () => {
  it("is detected from its table header", () => {
    expect(detectStatementFormat(mariItems)?.id).toBe("maribank");
  });

  it("maps rows to dates in the period, money in and out, payee and note; reports the bad row", () => {
    const { rows, errors } = format("maribank").parse(mariItems);
    expect(rows).toEqual<StatementRow[]>([
      { line: 1, date: "2026-03-31", type: "income", amount: 1.25, payee: "Interest", note: "Interest · Net Interest" },
      { line: 2, date: "2026-03-02", type: "expense", amount: 1234.5, payee: "Sample Grocer", note: "Sample Grocer · Card Payment" },
      { line: 3, date: "2026-03-03", type: "income", amount: 5000, payee: "Alexandra Bettina Dela Cruz Example", note: "Alexandra Bettina Dela Cruz Example · Transfer" },
      { line: 4, date: "2026-03-04", type: "expense", amount: 50, payee: "Sample Grocer", note: "Sample Grocer · Card Payment" },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ line: 5, message: "the row has both an outgoing and an incoming amount" });
  });

  it("puts a December to January statement's dates in the right year", () => {
    const items = [t(1, 231, 224, "15 DEC 2026 to 14 JAN 2027"), ...mariHeader(1, 400), ...mariRow(1, 440, "20 DEC", "Shop", "Card Payment", "1.00", "out"), ...mariRow(1, 480, "05 JAN", "Shop", "Card Payment", "2.00", "out")];
    expect(format("maribank").parse(items).rows.map((row) => row.date)).toEqual(["2026-12-20", "2027-01-05"]);
  });

  it("reports rows when the statement period is missing", () => {
    const items = [...mariHeader(1, 400), ...mariRow(1, 440, "20 DEC", "Shop", "Card Payment", "1.00", "out")];
    const result = format("maribank").parse(items);
    expect(result.rows).toEqual([]);
    expect(result.errors[0].message).toMatch(/statement period/);
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* BDO-style: signed "PHP" amounts, reference and description wrapping below the date.            */
/* ---------------------------------------------------------------------------------------------- */

function bdoPage(page: number, headerY: number): PdfTextItem[] {
  return [
    t(page, 390.6, headerY - 66, "Available balance"), t(page, 462.5, headerY - 65, "PHP 99.99"),
    t(page, 72.6, headerY - 62, "Account Number: 0000 0000 0000"),
    t(page, 78.6, headerY, "Date", 18.5), t(page, 143.9, headerY, "Reference", 41.2), t(page, 242.9, headerY, "Description", 45.9), t(page, 485.1, headerY, "Amount", 31.5),
  ];
}

const bdoItems: PdfTextItem[] = [
  t(1, 450.4, 60.9, "Exported date range"),
  ...bdoPage(1, 160.6),
  t(1, 76.4, 185.8, "Feb 3, 2026"), t(1, 143.9, 185.8, "IBTD"), t(1, 242.9, 185.8, "Received from Other Bank"), t(1, 474.9, 185.8, "PHP 500.00", 43.9),
  // Reference wraps after a hyphen; description wraps onto a second line.
  t(1, 76.4, 212.1, "Feb 2, 2026"), t(1, 143.9, 212.1, "XY-20260202-"), t(1, 242.9, 212.1, "Sent via Instapay ABC"), t(1, 459, 212, "-PHP 12,345.67", 59.9),
  t(1, 143.9, 225.6, "11112222"), t(1, 242.9, 225.6, "****1234"),
  // The reference wraps before a slash, the description runs onto the next page.
  t(1, 76.4, 252.3, "Feb 1, 2026"), t(1, 143.9, 252.3, "W/D FR SAV SAMPLE"), t(1, 242.9, 252.3, "W/D FR SAV SAMPLE/0001"), t(1, 464.3, 252.3, "-PHP 1,000.00", 54.6),
  t(1, 143.9, 265.8, "/0001"),
  t(1, 273.9, 807.9, "Page 1 of 2"),
  ...bdoPage(2, 150.9),
  t(2, 242.9, 164.4, "SAMPLE BRANCH"),
  t(2, 76.4, 190.0, "Jan 31, 2026"), t(2, 143.9, 190.0, "INTEREST PAY SYS-GEN"), t(2, 242.9, 190.0, "INTEREST PAY SYS-GEN"), t(2, 486.6, 190.0, "PHP 0.15", 32.3),
  // A bad row: the amount cannot be read.
  t(2, 76.4, 216.3, "Jan 30, 2026"), t(2, 242.9, 216.3, "IBTW"), t(2, 470, 216.3, "PHP 1.2.3", 40),
  t(2, 272.8, 807.9, "Page 2 of 2"),
];

describe("BDO export", () => {
  it("is detected, reads signed amounts, joins wrapped references, and ignores the page heading", () => {
    expect(detectStatementFormat(bdoItems)?.id).toBe("bdo");
    const { rows, errors } = format("bdo").parse(bdoItems);
    expect(rows).toEqual<StatementRow[]>([
      { line: 1, date: "2026-02-03", type: "income", amount: 500, payee: "Received from Other Bank", note: "Ref IBTD · Received from Other Bank" },
      { line: 2, date: "2026-02-02", type: "expense", amount: 12345.67, payee: "Sent via Instapay ABC ****1234", note: "Ref XY-20260202-11112222 · Sent via Instapay ABC ****1234" },
      { line: 3, date: "2026-02-01", type: "expense", amount: 1000, payee: "W/D FR SAV SAMPLE/0001 SAMPLE BRANCH", note: "Ref W/D FR SAV SAMPLE/0001 · W/D FR SAV SAMPLE/0001 SAMPLE BRANCH" },
      { line: 4, date: "2026-01-31", type: "income", amount: 0.15, payee: "INTEREST PAY SYS-GEN", note: "INTEREST PAY SYS-GEN" },
    ]);
    expect(errors).toEqual([{ line: 5, message: 'amount "PHP 1.2.3" is not an amount', text: expect.any(String) }]);
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* GCash-style: date with time, centred description header, debit/credit/balance, balance rows.   */
/* ---------------------------------------------------------------------------------------------- */

const gcashItems: PdfTextItem[] = [
  t(1, 183.9, 45.9, "GCash Transaction History"),
  t(1, 247, 72.3, "2026-04-01 to 2026-04-30"),
  t(1, 50.1, 93.3, "Date and Time", 37.9), t(1, 211, 93.3, "Description", 29.6), t(1, 340.9, 93.3, "Reference No.", 36), t(1, 427, 93.3, "Debit", 14), t(1, 475.6, 93.3, "Credit", 16.6), t(1, 523.6, 93.3, "Balance", 20.3),
  t(1, 125.7, 104.1, "STARTING BALANCE"), t(1, 533.2, 104.1, "5.00", 10.5),
  // Description wraps onto a line above and below the date.
  t(1, 125.7, 114.9, "Received GCash from Sample Bank with account ending in 0000 and", 159), t(1, 50.1, 118.5, "2026-04-02 09:15 AM", 53.3), t(1, 329.2, 118.5, "1111111111111", 39), t(1, 475.6, 118.5, "300.00", 16.5), t(1, 527.2, 118.5, "305.00", 16.5),
  t(1, 125.7, 122.1, "invno:SAMPLE0001", 60),
  // A short description sits far left of its centred header.
  t(1, 50.1, 132.9, "2026-04-02 09:20 AM", 53.3), t(1, 125.7, 132.9, "Payment to Sample Telco", 46.9), t(1, 329.2, 132.9, "2222222222222", 39), t(1, 421, 132.9, "1250.00", 19.5), t(1, 533.2, 132.9, "5.00", 10.5),
  // A bad row: debit and credit both filled.
  t(1, 50.1, 147.3, "2026-04-03 01:00 PM", 53.3), t(1, 125.7, 147.3, "Odd Row"), t(1, 424, 147.3, "1.00", 16.5), t(1, 475.6, 147.3, "1.00", 16.5),
  t(1, 125.7, 201.3, "ENDING BALANCE"), t(1, 533.2, 201.3, "5.00", 10.5),
  t(1, 125.7, 212.2, "Total Debit"), t(1, 421, 212.2, "1251.00", 19.5),
  t(1, 125.7, 223, "Total Credit"), t(1, 472.6, 223, "301.00", 19.5),
];

describe("GCash history", () => {
  it("skips balance and total lines, reads amounts without separators, and reports the bad row", () => {
    expect(detectStatementFormat(gcashItems)?.id).toBe("gcash");
    const { rows, errors } = format("gcash").parse(gcashItems);
    expect(rows).toEqual<StatementRow[]>([
      {
        line: 1,
        date: "2026-04-02",
        type: "income",
        amount: 300,
        payee: "Received GCash from Sample Bank with account ending in 0000 and",
        note: "Received GCash from Sample Bank with account ending in 0000 and invno:SAMPLE0001 · Ref 1111111111111 · 09:15 AM",
      },
      { line: 2, date: "2026-04-02", type: "expense", amount: 1250, payee: "Payment to Sample Telco", note: "Payment to Sample Telco · Ref 2222222222222 · 09:20 AM" },
    ]);
    expect(errors).toEqual([{ line: 3, message: "the row has both a debit and a credit", text: expect.any(String) }]);
  });
});

describe("statement amounts and detection", () => {
  it("reads the number formats statements use", () => {
    expect(parseStatementAmount("1,234.56")).toEqual({ value: 1234.56, negative: false });
    expect(parseStatementAmount("-PHP 30,000.00")).toEqual({ value: 30000, negative: true });
    expect(parseStatementAmount("PHP 0.15")).toEqual({ value: 0.15, negative: false });
    expect(parseStatementAmount("₱99")).toEqual({ value: 99, negative: false });
    expect(parseStatementAmount("(12.50)")).toEqual({ value: 12.5, negative: true });
    expect(parseStatementAmount("12.50-")).toEqual({ value: 12.5, negative: true });
    expect(parseStatementAmount("4821.37")).toEqual({ value: 4821.37, negative: false });
    expect(parseStatementAmount("12,34.00")).toBeNull();
    expect(parseStatementAmount("Transfer")).toBeNull();
  });

  it("finds no format in an unrelated PDF", () => {
    expect(detectStatementFormat([t(1, 50, 50, "Invoice"), t(1, 50, 70, "Item"), t(1, 200, 70, "Price")])).toBeNull();
  });

  it("keeps the CSV header error and names the accepted formats", () => {
    const parsed = parseCsvImport("when,what\n2026-01-01,x", { accounts: [], categories: [], buckets: [] });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors[0].message).toBe("Header must be date,type,amount,account,destination_account,category,budget_bucket,payee,note.");
    expect(parsed.errors[1].message).toBe(
      "Kinsenas reads these formats: Kinsenas CSV; MariBank savings statement (PDF); BDO account transaction export (PDF); GCash transaction history (PDF); MariBank app transaction history (screenshot); Bank or e-wallet app screenshot (GCash, BDO and others).",
    );
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* Planning the import: account, categories from earlier payees, fallbacks, duplicates.           */
/* ---------------------------------------------------------------------------------------------- */

function tx(partial: Partial<Transaction>): Transaction {
  return {
    id: Math.random().toString(36).slice(2),
    type: "expense",
    amount: 0,
    date: "2026-03-01",
    accountId: "acc-bank",
    destinationAccountId: null,
    categoryId: null,
    bucketId: null,
    payee: "",
    note: "",
    savingsGoalId: null,
    paydaySalary: false,
    createdAt: "2026-03-01T00:00:00Z",
    ...partial,
  };
}

const data: Pick<WorkspaceData, "accounts" | "categories" | "buckets" | "transactions"> = {
  accounts: [
    { id: "acc-bank", name: "Bank", type: "checking" as WorkspaceData["accounts"][number]["type"], openingBalance: 0, archived: false },
    { id: "acc-wallet", name: "Wallet", type: "checking" as WorkspaceData["accounts"][number]["type"], openingBalance: 0, archived: false },
  ],
  categories: [
    { id: "cat-food", name: "Food", kind: "expense", archived: false },
    { id: "cat-misc", name: "Misc", kind: "expense", archived: false },
    { id: "cat-salary", name: "Salary", kind: "income", archived: false },
    { id: "cat-other-in", name: "Other income", kind: "income", archived: false },
  ],
  buckets: [
    { id: "b-needs", name: "Needs", archived: false },
    { id: "b-wants", name: "Wants", archived: false },
  ],
  transactions: [
    // Earlier use of the payee: suggests Food / Needs.
    tx({ date: "2026-02-10", amount: 80, payee: "Sample Grocer", categoryId: "cat-food", bucketId: "b-needs" }),
    // Already saved from this statement: one of the two equal rows on 2026-03-04.
    tx({ date: "2026-03-04", amount: 50, payee: "sample grocer", categoryId: "cat-food", bucketId: "b-needs" }),
    // Same date, amount and payee but another account: not a duplicate.
    tx({ date: "2026-03-05", amount: 20, payee: "Corner Store", accountId: "acc-wallet", categoryId: "cat-misc", bucketId: "b-wants" }),
  ],
};

const statement: StatementRow[] = [
  { line: 1, date: "2026-03-04", type: "expense", amount: 50, payee: "Sample Grocer", note: "" },
  { line: 2, date: "2026-03-04", type: "expense", amount: 50, payee: "Sample Grocer", note: "" },
  { line: 3, date: "2026-03-05", type: "expense", amount: 20, payee: "Corner Store", note: "Corner Store · Card Payment" },
  { line: 4, date: "2026-03-06", type: "income", amount: 1000, payee: "Employer Inc", note: "" },
  { line: 5, date: "2026-03-07", type: "expense", amount: 75.5, payee: "New Cafe", note: "" },
];

describe("statement import plan", () => {
  it("needs fallbacks for new payees and writes nothing for them until they are picked", () => {
    const plan = planStatementImport(data, statement, { accountId: "acc-bank", incomeCategoryId: null, expenseCategoryId: null, expenseBucketId: null });
    expect(plan.duplicates).toBe(1);
    expect(plan.missing).toEqual({ income: 1, expense: 1, transfer: 0 });
    // Corner Store was used before (in another account), so it keeps Misc / Wants; it is not a duplicate there.
    expect(plan.preview.map((row) => row.status)).toEqual(["duplicate", "ready", "ready", "needs-category", "needs-category"]);
    expect(plan.rows).toEqual([
      { date: "2026-03-04", type: "expense", amount: 50, account: "Bank", destinationAccount: null, category: "Food", budgetBucket: "Needs", payee: "Sample Grocer", note: "" },
      { date: "2026-03-05", type: "expense", amount: 20, account: "Bank", destinationAccount: null, category: "Misc", budgetBucket: "Wants", payee: "Corner Store", note: "Corner Store · Card Payment" },
    ]);
  });

  it("uses the fallbacks for new payees and skips every row on a second import", () => {
    const choices = { accountId: "acc-bank", incomeCategoryId: "cat-other-in", expenseCategoryId: "cat-food", expenseBucketId: "b-wants" };
    const plan = planStatementImport(data, statement, choices);
    expect(plan.missing).toEqual({ income: 0, expense: 0, transfer: 0 });
    expect(plan.rows.map((row) => [row.payee, row.type, row.category, row.budgetBucket])).toEqual([
      ["Sample Grocer", "expense", "Food", "Needs"],
      ["Corner Store", "expense", "Misc", "Wants"],
      ["Employer Inc", "income", "Other income", null],
      ["New Cafe", "expense", "Food", "Wants"],
    ]);

    const saved = plan.rows.map((row) => tx({ date: row.date, amount: row.amount, payee: row.payee, type: row.type }));
    const again = planStatementImport({ ...data, transactions: [...data.transactions, ...saved] }, statement, choices);
    expect(again.rows).toEqual([]);
    expect(again.duplicates).toBe(5);
  });

  it("lets each row pick its own category and bucket, over the earlier payee and the fallbacks", () => {
    const plan = planStatementImport(data, statement, {
      accountId: "acc-bank",
      incomeCategoryId: null,
      expenseCategoryId: null,
      expenseBucketId: null,
      rows: {
        2: { bucketId: "b-wants" },
        4: { categoryId: "cat-salary", bucketId: "b-needs" },
        5: { categoryId: "cat-misc", bucketId: "b-needs" },
      },
    });
    expect(plan.missing).toEqual({ income: 0, expense: 0, transfer: 0 });
    expect(plan.preview.map((row) => [row.line, row.status, row.categoryId, row.bucketId, row.suggested])).toEqual([
      [1, "duplicate", null, null, false],
      [2, "ready", "cat-food", "b-wants", false],
      [3, "ready", "cat-misc", "b-wants", true],
      // Income never takes a bucket, even when one is sent.
      [4, "ready", "cat-salary", null, false],
      [5, "ready", "cat-misc", "b-needs", false],
    ]);
    expect(plan.createOther).toEqual({ income: false, expense: false });
  });

  it("names an Other category that is still to be created, and says which kinds need it", () => {
    const plan = planStatementImport(data, statement, {
      accountId: "acc-bank",
      incomeCategoryId: NEW_OTHER_CATEGORY,
      expenseCategoryId: null,
      expenseBucketId: "b-wants",
      rows: { 5: { categoryId: NEW_OTHER_CATEGORY } },
    });
    expect(plan.createOther).toEqual({ income: true, expense: true });
    expect(plan.rows.filter((row) => row.category === "Other").map((row) => [row.payee, row.type])).toEqual([
      ["Employer Inc", "income"],
      ["New Cafe", "expense"],
    ]);
  });

  it("puts a row back to needing a category when its choice is cleared", () => {
    const plan = planStatementImport(data, statement, {
      accountId: "acc-bank",
      incomeCategoryId: "cat-salary",
      expenseCategoryId: "cat-misc",
      expenseBucketId: "b-wants",
      rows: { 2: { categoryId: null } },
    });
    expect(plan.preview[1].status).toBe("needs-category");
    expect(plan.missing.expense).toBe(1);
  });

  const fallbacks = { accountId: "acc-bank", incomeCategoryId: "cat-salary", expenseCategoryId: "cat-misc", expenseBucketId: "b-wants" };

  it("writes money out as a transfer to the other account, with no category or bucket", () => {
    const plan = planStatementImport(data, statement, { ...fallbacks, rows: { 5: { transfer: true, otherAccountId: "acc-wallet" } } });
    expect(plan.preview[4]).toMatchObject({ status: "ready", transfer: true, otherAccountId: "acc-wallet", otherAccount: "Wallet", categoryId: null, bucketId: null });
    expect(plan.rows.at(-1)).toEqual({
      date: "2026-03-07",
      type: "transfer",
      amount: 75.5,
      account: "Bank",
      destinationAccount: "Wallet",
      category: null,
      budgetBucket: null,
      payee: "New Cafe",
      note: "",
    });
    expect(plan.missing).toEqual({ income: 0, expense: 0, transfer: 0 });
  });

  it("writes money in as a transfer from the other account and never asks for Other", () => {
    const plan = planStatementImport(data, statement, {
      ...fallbacks,
      incomeCategoryId: NEW_OTHER_CATEGORY,
      rows: { 4: { categoryId: NEW_OTHER_CATEGORY, transfer: true, otherAccountId: "acc-wallet" } },
    });
    const row = plan.rows.find((item) => item.payee === "Employer Inc");
    expect(row).toMatchObject({ type: "transfer", account: "Wallet", destinationAccount: "Bank", category: null, budgetBucket: null, amount: 1000 });
    expect(plan.preview[3]).toMatchObject({ status: "ready", transfer: true, otherAccount: "Wallet" });
    expect(plan.createOther).toEqual({ income: false, expense: false });
  });

  it("needs an account when the transfer has none, the import account, or an archived one", () => {
    const archived = { ...data, accounts: [...data.accounts, { ...data.accounts[1], id: "acc-old", name: "Old", archived: true }] };
    const plan = planStatementImport(archived, statement, {
      ...fallbacks,
      rows: {
        2: { transfer: true },
        4: { transfer: true, otherAccountId: "acc-bank" },
        5: { transfer: true, otherAccountId: "acc-old" },
      },
    });
    expect(plan.preview.map((row) => [row.line, row.status, row.otherAccount])).toEqual([
      [1, "duplicate", null],
      [2, "needs-account", null],
      [3, "ready", null],
      [4, "needs-account", null],
      [5, "needs-account", null],
    ]);
    expect(plan.missing).toEqual({ income: 0, expense: 0, transfer: 3 });
    expect(plan.rows.map((row) => row.payee)).toEqual(["Corner Store"]);
  });

  it("brings back the picked category and bucket when a row stops being a transfer", () => {
    const own = { categoryId: "cat-food", bucketId: "b-needs", otherAccountId: "acc-wallet" };
    const asTransfer = planStatementImport(data, statement, { ...fallbacks, rows: { 5: { ...own, transfer: true } } });
    expect(asTransfer.rows.at(-1)?.type).toBe("transfer");
    const back = planStatementImport(data, statement, { ...fallbacks, rows: { 5: { ...own, transfer: false } } });
    expect(back.preview[4]).toMatchObject({ status: "ready", transfer: false, otherAccount: null, categoryId: "cat-food", bucketId: "b-needs" });
    expect(back.rows.at(-1)).toMatchObject({ type: "expense", account: "Bank", destinationAccount: null, category: "Food", budgetBucket: "Needs" });
  });

  it("still skips a duplicate before its transfer choice applies", () => {
    const plan = planStatementImport(data, statement, { ...fallbacks, rows: { 1: { transfer: true, otherAccountId: "acc-wallet" } } });
    expect(plan.duplicates).toBe(1);
    expect(plan.preview[0]).toMatchObject({ status: "duplicate", transfer: false, otherAccountId: null });
    expect(plan.rows.filter((row) => row.type === "transfer")).toEqual([]);
    expect(plan.rows).toHaveLength(4);
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* Code review fixes (handoff 2026-12-12T100338Z).                                               */
/* ---------------------------------------------------------------------------------------------- */

describe("review fixes", () => {
  it("B1: puts a bare month in a period that crosses a year on that month's last day in the right year", () => {
    const items = [
      t(1, 231, 224, "15 DEC 2026 to 14 JAN 2027"),
      ...mariHeader(1, 400),
      ...mariRow(1, 440, "DEC", "Interest", "Net Interest", "1.00", "in"),
      ...mariRow(1, 480, "JAN", "Interest", "Net Interest", "2.00", "in"),
    ];
    expect(format("maribank").parse(items).rows.map((row) => row.date)).toEqual(["2026-12-31", "2027-01-14"]);
  });

  it("S1: still finds a date that pdf.js splits into adjacent items", () => {
    const mari = [
      t(1, 231, 224, "01 MAR 2026 to 31 MAR 2026"),
      ...mariHeader(1, 400),
      t(1, 169.1, 433.5, "Shop"), t(1, 48.5, 440, "02", 9.8), t(1, 60.6, 440, "MAR", 18.3), t(1, 402.1, 440, "5.00", 22.6), t(1, 169.1, 447.1, "Card Payment"),
    ];
    const mariRows = format("maribank").parse(mari).rows;
    expect(mariRows.map((row) => [row.date, row.payee])).toEqual([["2026-03-02", "Shop"]]);

    const gcash = [
      ...gcashItems.slice(0, 8),
      t(1, 50.1, 118.5, "2026-04-02", 30), t(1, 82.3, 118.5, "09:15 AM", 22), t(1, 125.7, 118.5, "Payment to Shop", 46.9), t(1, 329.2, 118.5, "3333333333333", 39), t(1, 424, 118.5, "9.00", 16.5),
    ];
    expect(format("gcash").parse(gcash).rows.map((row) => [row.date, row.payee, row.amount])).toEqual([["2026-04-02", "Payment to Shop", 9]]);
  });

  it("S2: attaches a description wrapped further above its date to that row, not the one before", () => {
    const items = [
      ...gcashItems.slice(0, 8),
      t(1, 50.1, 120, "2026-04-02 09:15 AM", 53.3), t(1, 125.7, 120, "Payment to First", 46.9), t(1, 424, 120, "1.00", 16.5),
      // The next row's description wraps 8pt above and below its date, more than the old 6pt limit.
      t(1, 125.7, 142, "Received from a sender whose name is long", 150), t(1, 50.1, 150, "2026-04-02 09:20 AM", 53.3), t(1, 475.6, 150, "2.00", 16.5),
      t(1, 125.7, 158, "and wraps", 40),
    ];
    const rows = format("gcash").parse(items).rows;
    expect(rows.map((row) => row.payee)).toEqual(["Payment to First", "Received from a sender whose name is long"]);
    expect(rows[0].note).not.toContain("sender");
    expect(rows[1].note).toContain("and wraps");
  });

  it("S2: a BDO continuation at the top of a page joins the row from the previous page", () => {
    const items = [
      ...bdoPage(1, 160.6),
      t(1, 76.4, 790, "Feb 2, 2026"), t(1, 143.9, 790, "REF-1"), t(1, 242.9, 790, "First line"), t(1, 470, 790, "-PHP 5.00", 40),
      ...bdoPage(2, 150.9),
      // 12pt below the header and 14pt above the next date: still the previous page's row.
      t(2, 242.9, 163, "Second line"),
      t(2, 76.4, 177, "Feb 1, 2026"), t(2, 143.9, 177, "REF-2"), t(2, 242.9, 177, "Next row"), t(2, 474.9, 177, "PHP 6.00", 40),
    ];
    const rows = format("bdo").parse(items).rows;
    expect(rows.map((row) => row.payee)).toEqual(["First line Second line", "Next row"]);
  });

  it("N3: rejects an amount with two signs", () => {
    expect(parseStatementAmount("--500")).toBeNull();
    expect(parseStatementAmount("-PHP -5.00")).toBeNull();
    expect(parseStatementAmount("(5.00)-")).toBeNull();
  });

  it("S6: finds an earlier payee even when many other payees were used more often", () => {
    const many = Array.from({ length: 80 }, (_, index) =>
      [0, 1, 2].map(() => tx({ date: "2026-01-05", amount: 1, payee: `Busy Payee ${index}`, categoryId: "cat-misc", bucketId: "b-wants" })),
    ).flat();
    const plan = planStatementImport(
      { ...data, transactions: [...many, tx({ date: "2026-01-02", amount: 3, payee: "Rare Shop", categoryId: "cat-food", bucketId: "b-needs" })] },
      [{ line: 1, date: "2026-03-09", type: "expense", amount: 4, payee: "Rare Shop", note: "" }],
      { accountId: "acc-bank", incomeCategoryId: null, expenseCategoryId: null, expenseBucketId: null },
    );
    expect(plan.preview[0]).toMatchObject({ status: "ready", category: "Food", bucket: "Needs", suggested: true });
  });
});


describe("transfer pairs across accounts", () => {
  const choices = { accountId: "acc-wallet", incomeCategoryId: "cat-other-in", expenseCategoryId: "cat-misc", expenseBucketId: "b-wants" };
  const received: StatementRow = { line: 1, date: "2026-04-02", type: "income", amount: 500, payee: "Received from Bank", note: "" };
  const sent: StatementRow = { line: 2, date: "2026-04-03", type: "expense", amount: 120, payee: "Send to Bank", note: "" };
  const base = (transactions: Transaction[], extra: Partial<WorkspaceData> = {}) => ({ ...data, transactions, ...extra });

  it("links money in to the matching expense in the other account and converts it, adding no row", () => {
    const bankOut = tx({ id: "t-out", date: "2026-04-01", amount: 500, payee: "Transfer to Wallet", note: "app", categoryId: "cat-misc", bucketId: "b-wants" });
    const plan = planStatementImport(base([bankOut]), [received], choices);
    expect(plan.rows).toEqual([]);
    expect(plan.preview[0]).toMatchObject({ status: "ready", linked: true, transfer: true, otherAccount: "Bank", pair: { kind: "opposite", transactionId: "t-out", account: "Bank" } });
    expect(plan.links).toEqual([
      {
        transactionId: "t-out",
        input: { type: "transfer", amount: 500, date: "2026-04-01", accountId: "acc-bank", destinationAccountId: "acc-wallet", payee: "Transfer to Wallet", note: "app" },
      },
    ]);
  });

  it("produces a link the app's own save accepts: the expense becomes one transfer, no category or bucket", () => {
    const bankOut = tx({ id: "t-out", date: "2026-04-01", amount: 500, payee: "Transfer to Wallet", categoryId: "cat-misc", bucketId: "b-wants" });
    const workspace: WorkspaceData = { ...emptyWorkspace(), ...base([bankOut]) };
    const [link] = planStatementImport(workspace, [received], choices).links;
    const saved = saveTransaction(workspace, link.input, link.transactionId);
    expect(saved.ok).toBe(true);
    const after = saved.ok ? saved.data.transactions : [];
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: "t-out", type: "transfer", accountId: "acc-bank", destinationAccountId: "acc-wallet", categoryId: null, bucketId: null, amount: 500 });
    // Importing the same statement again now finds the transfer and skips the row.
    const again = planStatementImport({ ...workspace, transactions: after }, [received], choices);
    expect(again).toMatchObject({ rows: [], links: [], duplicates: 1 });
  });

  it("links money out the other way round: from this account into the other", () => {
    const bankIn = tx({ id: "t-in", type: "income", date: "2026-04-05", amount: 120, payee: "From Wallet", categoryId: "cat-other-in" });
    const plan = planStatementImport(base([bankIn]), [sent], choices);
    expect(plan.links[0].input).toMatchObject({ accountId: "acc-wallet", destinationAccountId: "acc-bank" });
  });

  it("can be switched off, and then imports as a plain row that still shows the match", () => {
    const bankOut = tx({ id: "t-out", date: "2026-04-01", amount: 500, payee: "Transfer to Wallet" });
    const plan = planStatementImport(base([bankOut]), [received], { ...choices, rows: { 1: { link: false } } });
    expect(plan.links).toEqual([]);
    expect(plan.rows).toHaveLength(1);
    expect(plan.preview[0]).toMatchObject({ linked: false, transfer: false, pair: { kind: "opposite" } });
  });

  it("skips a row already saved as a transfer from the other statement, whatever its payee", () => {
    const saved = tx({ id: "t-tr", type: "transfer", date: "2026-04-01", amount: 500, accountId: "acc-bank", destinationAccountId: "acc-wallet", payee: "Transfer to Wallet" });
    const plan = planStatementImport(base([saved]), [received], choices);
    expect(plan.duplicates).toBe(1);
    expect(plan.rows).toEqual([]);
    expect(plan.preview[0]).toMatchObject({ status: "duplicate", pair: { kind: "saved-transfer", account: "Bank" } });
  });

  it("does not match the wrong direction, another amount, or more than 3 days apart", () => {
    const transactions = [
      tx({ type: "income", date: "2026-04-02", amount: 500, payee: "Bank income" }),
      tx({ date: "2026-04-02", amount: 499.99, payee: "Close amount" }),
      tx({ date: "2026-03-29", amount: 500, payee: "Too early" }),
      tx({ type: "transfer", date: "2026-04-02", amount: 500, accountId: "acc-wallet", destinationAccountId: "acc-bank", payee: "Wrong way" }),
    ];
    const plan = planStatementImport(base(transactions), [received], choices);
    expect(plan.links).toEqual([]);
    expect(plan.duplicates).toBe(0);
    expect(plan.preview[0].pair).toBeNull();
  });

  it("leaves two equally close matches alone, and uses each match for one row only", () => {
    const tied = [tx({ date: "2026-04-01", amount: 500, payee: "A" }), tx({ date: "2026-04-03", amount: 500, payee: "B" })];
    expect(planStatementImport(base(tied), [received], choices).preview[0].pair).toBeNull();

    const one = [tx({ id: "only", date: "2026-04-02", amount: 500, payee: "Transfer to Wallet" })];
    const plan = planStatementImport(base(one), [received, { ...received, line: 3 }], choices);
    expect(plan.links).toHaveLength(1);
    expect(plan.preview[1]).toMatchObject({ linked: false, pair: null });
  });

  it("never converts a transaction a split, bill payment, savings goal or payday salary depends on", () => {
    const transactions = [
      tx({ id: "split", date: "2026-04-02", amount: 500 }),
      tx({ id: "bill", date: "2026-04-02", amount: 500 }),
      tx({ id: "goal", date: "2026-04-02", amount: 500, savingsGoalId: "g1" }),
      tx({ id: "salary", type: "expense", date: "2026-04-02", amount: 500, paydaySalary: true }),
    ];
    const extra = {
      splits: [{ transactionId: "split" }] as unknown as WorkspaceData["splits"],
      billPayments: [{ transactionId: "bill" }] as unknown as WorkspaceData["billPayments"],
    };
    const plan = planStatementImport(base(transactions, extra), [received], choices);
    expect(plan.links).toEqual([]);
    expect(plan.preview[0].pair).toBeNull();
  });
});

describe("import date range", () => {
  const choices = { accountId: "acc-bank", incomeCategoryId: "cat-salary", expenseCategoryId: "cat-misc", expenseBucketId: "b-wants" };
  const rows: StatementRow[] = [
    { line: 1, date: "2026-05-01", type: "expense", amount: 10, payee: "Shop A", note: "" },
    { line: 2, date: "2026-05-10", type: "expense", amount: 20, payee: "Shop B", note: "" },
    { line: 3, date: "2026-05-20", type: "income", amount: 30, payee: "Client C", note: "" },
    { line: 4, date: "2026-05-31", type: "expense", amount: 40, payee: "Shop D", note: "" },
  ];
  const empty = { ...data, transactions: [] };

  it("includes both ends and counts the rest as outside", () => {
    const plan = planStatementImport(empty, rows, { ...choices, from: "2026-05-10", to: "2026-05-20" });
    expect(plan.rows.map((row) => row.payee)).toEqual(["Shop B", "Client C"]);
    expect(plan.preview).toHaveLength(2);
    expect(plan.outside).toBe(2);
  });

  it("treats an empty end as open", () => {
    expect(planStatementImport(empty, rows, { ...choices, from: "2026-05-20" }).rows.map((row) => row.payee)).toEqual(["Client C", "Shop D"]);
    expect(planStatementImport(empty, rows, { ...choices, to: "2026-05-01", from: "" }).rows.map((row) => row.payee)).toEqual(["Shop A"]);
    expect(planStatementImport(empty, rows, choices)).toMatchObject({ outside: 0 });
  });

  it("leaves rows out before matching, so they never claim an existing transaction", () => {
    const saved = tx({ id: "saved", date: "2026-05-10", amount: 20, payee: "Shop B" });
    const plan = planStatementImport({ ...data, transactions: [saved] }, rows, { ...choices, from: "2026-05-11" });
    expect(plan.duplicates).toBe(0);
    expect(plan.outside).toBe(2);
  });

  it("checks dates as text in YYYY-MM-DD order", () => {
    expect(inDateRange("2026-05-10", "2026-05-10", "2026-05-10")).toBe(true);
    expect(inDateRange("2026-05-09", "2026-05-10", null)).toBe(false);
    expect(inDateRange("2026-06-01", null, "2026-05-31")).toBe(false);
    expect(inDateRange("2026-06-01", "", "")).toBe(true);
  });
});
