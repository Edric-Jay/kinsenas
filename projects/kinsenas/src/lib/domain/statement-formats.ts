import { isValidISODate } from "./dates";
import { roundMoney } from "./money";
import { documentLines, groupLines, isHeaderLine, rebuildTable, type PdfTextItem, type TableLayout, type TableRow } from "./pdf-table";

/** One transaction read from a statement, before it is matched to a Kinsenas account or category. */
export type StatementRow = {
  /** 1-based position in the statement, for messages. */
  line: number;
  date: string;
  type: "income" | "expense";
  amount: number;
  payee: string;
  note: string;
  /** Set when the row was read from a screenshot and something about it should be checked by eye. */
  check?: string;
};

export type StatementError = { line: number; message: string; text: string };

export type StatementParse = { rows: StatementRow[]; errors: StatementError[] };

export type StatementFormat = {
  id: string;
  label: string;
  layout: TableLayout;
  parse: (items: PdfTextItem[]) => StatementParse;
};

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const MAX_PAYEE = 200;
const MAX_NOTE = 2000;

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function lastDay(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Reads "1,234.56", "PHP 1,234.56", "-PHP 1,234.56", "PHP -1,234.56", "₱1,234.56", "(1,234.56)" and "1,234.56-".
 * Returns the size and whether the text marks it as money out, or null when the text is not an amount. More
 * than one sign ("--500", "PHP--500", "(-500)", "-500-") is not an amount.
 */
export function parseStatementAmount(text: string): { value: number; negative: boolean } | null {
  let source = text.replace(/\s+/g, "").trim();
  let signs = 0;
  if (/^\(.*\)$/.test(source)) {
    signs += 1;
    source = source.slice(1, -1);
  }
  if (source.startsWith("-")) {
    signs += 1;
    source = source.slice(1);
  }
  if (source.endsWith("-")) {
    signs += 1;
    source = source.slice(0, -1);
  }
  source = source.replace(/^(PHP|₱|P)/i, "");
  if (source.startsWith("-")) {
    signs += 1;
    source = source.slice(1);
  }
  if (signs > 1) return null;
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(source)) return null;
  const value = roundMoney(Number(source.replaceAll(",", "")));
  return { value, negative: signs === 1 };
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Joins wrapped pieces of one value: no space after a trailing "-" or before a leading "/". */
function joinWrapped(parts: string[] | undefined): string {
  let result = "";
  for (const part of parts ?? []) {
    if (!result) result = part;
    else if (result.endsWith("-") || part.startsWith("/")) result += part;
    else result += ` ${part}`;
  }
  return result.trim();
}

function rowText(row: TableRow): string {
  return Object.values(row.cells).flat().join(" ");
}

/* ------------------------------------------------------------------------------------------------ */
/* MariBank savings statement                                                                       */
/* DATE | TRANSACTION | OUTGOING (PHP) | INCOMING (PHP). The date is "01 NOV" (the year comes from the */
/* "01 NOV 2026 to 30 NOV 2026" period line) and the description sits on a line above and below it.  */
/* ------------------------------------------------------------------------------------------------ */

const mariLayout: TableLayout = {
  columns: [
    { key: "date", header: "DATE" },
    { key: "description", header: "TRANSACTION" },
    { key: "out", header: "OUTGOING" },
    { key: "in", header: "INCOMING" },
  ],
  anchor: "date",
  anchorPattern: /^(\d{1,2} )?[A-Z]{3}$/i,
  stopPatterns: [/TAX DETAILS/i, /^DATE\b(?!.*TRANSACTION)/i],
  ignorePatterns: [/^page \d+ of \d+$/i],
  wrap: "around",
};

type Period = { start: string; end: string; startYear: number; endYear: number };

function findPeriod(items: PdfTextItem[]): Period | null {
  const pattern = /(\d{1,2}) ([A-Za-z]{3}) (\d{4}) to (\d{1,2}) ([A-Za-z]{3}) (\d{4})/;
  for (const text of documentLines(items)) {
    const match = pattern.exec(text);
    if (!match) continue;
    const startMonth = MONTHS[match[2].toLowerCase()];
    const endMonth = MONTHS[match[5].toLowerCase()];
    if (!startMonth || !endMonth) continue;
    const start = iso(Number(match[3]), startMonth, Number(match[1]));
    const end = iso(Number(match[6]), endMonth, Number(match[4]));
    if (!isValidISODate(start) || !isValidISODate(end)) continue;
    return { start, end, startYear: Number(match[3]), endYear: Number(match[6]) };
  }
  return null;
}

/**
 * "01 NOV" inside the period. A bare month ("NOV", used for the monthly interest line) takes the month's last
 * day, in the year whose month overlaps the period, clamped to the period's end ("JAN" in 15 DEC 2026 to
 * 14 JAN 2027 is 2027-01-14; "DEC" is 2026-12-31).
 */
export function mariDate(text: string, period: Period): string | null {
  const match = /^(?:(\d{1,2}) )?([A-Za-z]{3})$/.exec(text.trim());
  if (!match) return null;
  const month = MONTHS[match[2].toLowerCase()];
  if (!month) return null;
  for (const year of [period.endYear, period.startYear]) {
    if (!match[1]) {
      const first = iso(year, month, 1);
      const last = iso(year, month, lastDay(year, month));
      if (last < period.start || first > period.end) continue;
      return last > period.end ? period.end : last;
    }
    const date = iso(year, month, Number(match[1]));
    if (isValidISODate(date) && date >= period.start && date <= period.end) return date;
  }
  return null;
}

function parseMari(items: PdfTextItem[]): StatementParse {
  const table = rebuildTable(items, mariLayout);
  const period = findPeriod(items);
  const rows: StatementRow[] = [];
  const errors: StatementError[] = [];
  table.rows.forEach((row, index) => {
    const line = index + 1;
    const text = rowText(row);
    const problems: string[] = [];
    const dateText = row.cells.date?.[0] ?? "";
    const date = period ? mariDate(dateText, period) : null;
    if (!period) problems.push("the statement period (\"01 NOV 2026 to 30 NOV 2026\") was not found");
    else if (!date) problems.push(`date "${dateText}" is not inside the statement period`);

    const outText = row.cells.out?.join(" ") ?? "";
    const inText = row.cells.in?.join(" ") ?? "";
    const out = outText ? parseStatementAmount(outText) : null;
    const incoming = inText ? parseStatementAmount(inText) : null;
    if (outText && !out) problems.push(`outgoing "${outText}" is not an amount`);
    if (inText && !incoming) problems.push(`incoming "${inText}" is not an amount`);
    if (outText && inText) problems.push("the row has both an outgoing and an incoming amount");
    if (!outText && !inText) problems.push("the row has no amount");
    const amount = out?.value ?? incoming?.value ?? 0;
    if ((out || incoming) && !(amount > 0)) problems.push("amount must be greater than zero");

    const description = row.cells.description ?? [];
    if (description.length === 0) problems.push("the row has no description");

    if (problems.length > 0) {
      errors.push({ line, message: problems.join("; "), text });
      return;
    }
    // The last line is the kind ("Transfer", "Card Payment"); a long payee wraps onto the lines above it.
    const payee = description.length > 1 ? description.slice(0, -1).join(" ") : description[0];
    const kind = description.length > 1 ? description[description.length - 1] : "";
    rows.push({
      line,
      date: date!,
      type: out ? "expense" : "income",
      amount,
      payee: clip(payee, MAX_PAYEE),
      note: clip([payee, kind].filter(Boolean).join(" · "), MAX_NOTE),
    });
  });
  return { rows, errors };
}

/* ------------------------------------------------------------------------------------------------ */
/* BDO account transaction export                                                                   */
/* Date | Reference | Description | Amount. "Nov 27, 2026", "PHP 500.00" in and "-PHP 500.00" out.  */
/* Reference and description wrap onto the lines below the date.                                    */
/* ------------------------------------------------------------------------------------------------ */

const bdoLayout: TableLayout = {
  columns: [
    { key: "date", header: "Date" },
    { key: "reference", header: "Reference" },
    { key: "description", header: "Description" },
    { key: "amount", header: "Amount" },
  ],
  anchor: "date",
  anchorPattern: /^[A-Za-z]{3} \d{1,2}, \d{4}$/,
  ignorePatterns: [/^page \d+ of \d+$/i],
  wrap: "below",
};

export function bdoDate(text: string): string | null {
  const match = /^([A-Za-z]{3}) (\d{1,2}), (\d{4})$/.exec(text.trim());
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase()];
  if (!month) return null;
  const date = iso(Number(match[3]), month, Number(match[2]));
  return isValidISODate(date) ? date : null;
}

function parseBdo(items: PdfTextItem[]): StatementParse {
  const table = rebuildTable(items, bdoLayout);
  const rows: StatementRow[] = [];
  const errors: StatementError[] = [];
  table.rows.forEach((row, index) => {
    const line = index + 1;
    const text = rowText(row);
    const problems: string[] = [];
    const dateText = row.cells.date?.[0] ?? "";
    const date = bdoDate(dateText);
    if (!date) problems.push(`date "${dateText}" is not a real date`);
    const amountText = row.cells.amount?.join(" ") ?? "";
    const amount = parseStatementAmount(amountText);
    if (!amountText) problems.push("the row has no amount");
    else if (!amount) problems.push(`amount "${amountText}" is not an amount`);
    else if (!(amount.value > 0)) problems.push("amount must be greater than zero");
    const reference = joinWrapped(row.cells.reference);
    const description = joinWrapped(row.cells.description);
    if (!description && !reference) problems.push("the row has no description");
    if (problems.length > 0) {
      errors.push({ line, message: problems.join("; "), text });
      return;
    }
    const payee = description || reference;
    const noteParts = [reference && reference !== description ? `Ref ${reference}` : "", description].filter(Boolean);
    rows.push({
      line,
      date: date!,
      type: amount!.negative ? "expense" : "income",
      amount: amount!.value,
      payee: clip(payee, MAX_PAYEE),
      note: clip(noteParts.join(" · "), MAX_NOTE),
    });
  });
  return { rows, errors };
}

/* ------------------------------------------------------------------------------------------------ */
/* GCash transaction history                                                                        */
/* Date and Time | Description | Reference No. | Debit | Credit | Balance. "2026-11-15 06:31 PM",     */
/* amounts without a currency sign and sometimes without thousands separators. A long description   */
/* wraps onto a line above and below the date. STARTING BALANCE, ENDING BALANCE and the totals are   */
/* not transactions.                                                                                */
/* ------------------------------------------------------------------------------------------------ */

const gcashLayout: TableLayout = {
  columns: [
    { key: "date", header: "Date and Time" },
    { key: "description", header: "Description" },
    { key: "reference", header: "Reference No." },
    { key: "debit", header: "Debit" },
    { key: "credit", header: "Credit" },
    { key: "balance", header: "Balance" },
  ],
  anchor: "date",
  anchorPattern: /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}( ?[AP]M)?$/i,
  stopPatterns: [/^ENDING BALANCE\b/i, /^Total (Debit|Credit)\b/i],
  ignorePatterns: [/^STARTING BALANCE\b/i, /^page \d+ of \d+$/i],
  wrap: "around",
};

function parseGcash(items: PdfTextItem[]): StatementParse {
  const table = rebuildTable(items, gcashLayout);
  const rows: StatementRow[] = [];
  const errors: StatementError[] = [];
  table.rows.forEach((row, index) => {
    const line = index + 1;
    const text = rowText(row);
    const problems: string[] = [];
    const dateText = row.cells.date?.[0] ?? "";
    const [datePart, ...timeParts] = dateText.split(" ");
    const date = isValidISODate(datePart) ? datePart : null;
    if (!date) problems.push(`date "${dateText}" is not a real date`);
    const debitText = row.cells.debit?.join(" ") ?? "";
    const creditText = row.cells.credit?.join(" ") ?? "";
    const debit = debitText ? parseStatementAmount(debitText) : null;
    const credit = creditText ? parseStatementAmount(creditText) : null;
    if (debitText && !debit) problems.push(`debit "${debitText}" is not an amount`);
    if (creditText && !credit) problems.push(`credit "${creditText}" is not an amount`);
    if (debitText && creditText) problems.push("the row has both a debit and a credit");
    if (!debitText && !creditText) problems.push("the row has no amount");
    const amount = debit?.value ?? credit?.value ?? 0;
    if ((debit || credit) && !(amount > 0)) problems.push("amount must be greater than zero");
    const descriptionLines = row.cells.description ?? [];
    const reference = joinWrapped(row.cells.reference);
    if (descriptionLines.length === 0) problems.push("the row has no description");
    if (problems.length > 0) {
      errors.push({ line, message: problems.join("; "), text });
      return;
    }
    // The first line names the other side ("Payment to GOMO"); wrapped lines carry invoice numbers.
    const noteParts = [descriptionLines.join(" "), reference ? `Ref ${reference}` : "", timeParts.join(" ")].filter(Boolean);
    rows.push({
      line,
      date: date!,
      type: debit ? "expense" : "income",
      amount,
      payee: clip(descriptionLines[0], MAX_PAYEE),
      note: clip(noteParts.join(" · "), MAX_NOTE),
    });
  });
  return { rows, errors };
}

export const STATEMENT_FORMATS: StatementFormat[] = [
  { id: "maribank", label: "MariBank savings statement (PDF)", layout: mariLayout, parse: parseMari },
  { id: "bdo", label: "BDO account transaction export (PDF)", layout: bdoLayout, parse: parseBdo },
  { id: "gcash", label: "GCash transaction history (PDF)", layout: gcashLayout, parse: parseGcash },
];

/** Names of every format the Import dialog reads, for messages. */
export const ACCEPTED_FORMATS = [
  "Kinsenas CSV",
  ...STATEMENT_FORMATS.map((format) => format.label),
  "MariBank app transaction history (screenshot)",
  "Bank or e-wallet app screenshot (GCash, BDO and others)",
];

/** The format whose table header appears in the document, or null. */
export function detectStatementFormat(items: PdfTextItem[]): StatementFormat | null {
  const lines = groupLines(items);
  return STATEMENT_FORMATS.find((format) => lines.some((line) => isHeaderLine(line, format.layout.columns))) ?? null;
}
