import type { StatementError, StatementParse, StatementRow } from "./statement-formats";

/**
 * Reads the MariBank app's "Transaction History" list from OCR words. Pure: no Tesseract here, so tests feed
 * made-up words. Each item in the app is three lines:
 *
 *   Payee (cut off with "…" when long)          -PHP 1,234.56   (money in is green, with "+")
 *   Kind (MariCard Debit, Transfer, Interest…)  USD 12.34 | Cancelled   (optional, right side)
 *   12 Dec 2026, 13:29
 *
 * Coordinates are pixels with y from the top; `page` is the screenshot's position when several are read.
 */
export type ScreenWord = {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Tesseract's confidence, 0 to 100. */
  confidence: number;
  page: number;
  /** For amount words: true when drawn in green, false when in dark ink, null when the colour was not read. */
  green?: boolean | null;
};

export type ScreenshotParse = StatementParse & {
  /** Items marked "Cancelled" in the app; they moved no money and are left out. */
  cancelled: number;
  /** Items seen in more than one screenshot (overlapping captures), counted once. */
  overlap: number;
};

export const MARI_APP_LABEL = "MariBank app transaction history (screenshot)";

export type Line = { page: number; top: number; bottom: number; words: ScreenWord[]; text: string };

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** "12 Dec 2026, 13:29", allowing OCR slips: a dot for the colon, a missing comma, "0ec" for "Dec". */
const DATE_LINE = /^(\d{1,2})\s+([A-Za-z0-9]{3})\s+(\d{4})[,.]?\s+(\d{1,2})[:.;](\d{2})$/;
/** An amount at the end of a line: optional sign, PHP (as OCR may read it), then 1,234.56. */
const AMOUNT_AT_END = /([+\-–—~]?)\s*(?:P\s?H\s?P|PHF|PhP|PHR|PH P)\s*([\d,.]*\d[.,]\d{2})$/i;
const CANCELLED = /\bcancel+ed\b/i;
const OTHER_CURRENCY = /\b(?:USD|EUR|JPY|SGD|GBP|AUD|HKD|CNY|KRW)\s*[\d,]+(?:\.\d{1,2})?\b/gi;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Words of one screenshot grouped into lines by their vertical centre. */
export function groupScreenLines(words: ScreenWord[]): Line[] {
  const tolerance = Math.max(4, median(words.map((word) => word.y1 - word.y0)) * 0.55);
  const sorted = words
    .filter((word) => word.text.trim() !== "")
    .slice()
    .sort((a, b) => a.page - b.page || (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
  const lines: Line[] = [];
  for (const word of sorted) {
    const centre = (word.y0 + word.y1) / 2;
    const last = lines[lines.length - 1];
    if (last && last.page === word.page && Math.abs(centre - (last.top + last.bottom) / 2) <= tolerance) {
      last.words.push(word);
      last.top = Math.min(last.top, word.y0);
      last.bottom = Math.max(last.bottom, word.y1);
    } else {
      lines.push({ page: word.page, top: word.y0, bottom: word.y1, words: [word], text: "" });
    }
  }
  for (const line of lines) {
    line.words.sort((a, b) => a.x0 - b.x0);
    line.text = line.words.map((word) => word.text).join(" ").replace(/\s+/g, " ").trim();
  }
  return lines;
}

function parseDateLine(text: string): { date: string; time: string } | null {
  const match = DATE_LINE.exec(text.trim());
  if (!match) return null;
  const monthText = match[2].toLowerCase().replace(/^0/, "d").replace(/^n0/, "no");
  const month = MONTHS[monthText];
  const day = Number(match[1]);
  if (!month || day < 1 || day > 31) return null;
  const date = `${match[3]}-${month}-${String(day).padStart(2, "0")}`;
  return { date, time: `${match[4].padStart(2, "0")}:${match[5]}` };
}

/** "1,469.06" as OCR may read it ("1.469.06", "1,469,06"): the last separator is the decimal point. */
export function amountValue(text: string): number | null {
  const digits = text.replace(/[^\d.,]/g, "");
  const match = /^(.*\d)[.,](\d{2})$/.exec(digits);
  if (!match) return null;
  const whole = match[1].replace(/[.,]/g, "");
  if (!/^\d+$/.test(whole)) return null;
  const value = Number(`${whole}.${match[2]}`);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function cleanPayee(text: string): string {
  return text
    .replace(/\s*(?:\.{2,}|…)\s*$/, "")
    .replace(/^[^A-Za-z0-9*]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the words look like the MariBank app's transaction list. */
export function looksLikeMariApp(words: ScreenWord[]): boolean {
  const lines = groupScreenLines(words);
  const dates = lines.filter((line) => parseDateLine(line.text) !== null).length;
  const amounts = lines.filter((line) => AMOUNT_AT_END.test(line.text)).length;
  return dates >= 1 && amounts >= 1;
}

export function parseMariAppWords(words: ScreenWord[]): ScreenshotParse {
  const lines = groupScreenLines(words);
  const rows: StatementRow[] = [];
  const errors: StatementError[] = [];
  let cancelled = 0;
  let overlap = 0;
  const seen = new Map<string, number>();
  const cancelledSeen = new Map<string, number>();

  // The list's left text edge, per screenshot: where date lines start. Words wholly left of it are icons.
  const leftEdge = new Map<number, number>();
  for (const line of lines) {
    if (!parseDateLine(line.text)) continue;
    const edges = leftEdge.get(line.page);
    leftEdge.set(line.page, edges === undefined ? line.words[0].x0 : Math.min(edges, line.words[0].x0));
  }
  const textOf = (line: Line) => {
    const edge = leftEdge.get(line.page);
    const kept = edge === undefined ? line.words : line.words.filter((word) => word.x1 > edge - 4);
    return kept.map((word) => word.text).join(" ").replace(/\s+/g, " ").trim();
  };

  let start = 0;
  let itemNumber = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const when = parseDateLine(textOf(line));
    if (!when) continue;
    itemNumber += 1;
    // The item's lines sit between the previous date line and this one, on the same screenshot.
    const window = lines.slice(start, index).filter((candidate) => candidate.page === line.page);
    start = index + 1;
    let amountAt = -1;
    for (let i = window.length - 1; i >= 0; i -= 1) {
      if (AMOUNT_AT_END.test(textOf(window[i]))) {
        amountAt = i;
        break;
      }
    }
    if (amountAt < 0) {
      errors.push({ line: itemNumber, message: `Couldn't read the amount of the item dated ${when.date} ${when.time}.`, text: textOf(line) });
      continue;
    }
    const amountLine = window[amountAt];
    const amountText = textOf(amountLine);
    const match = AMOUNT_AT_END.exec(amountText)!;
    const kindLines = window.slice(amountAt + 1).map(textOf);
    if (kindLines.some((text) => CANCELLED.test(text)) || CANCELLED.test(amountText)) {
      // Counted once when overlapping screenshots both show it.
      const key = `${when.date} ${when.time}|${amountText.toLowerCase()}`;
      const seenOn = cancelledSeen.get(key);
      if (seenOn === undefined || seenOn === line.page) cancelled += 1;
      if (seenOn === undefined) cancelledSeen.set(key, line.page);
      continue;
    }
    const amount = amountValue(match[2]);
    if (amount === null) {
      errors.push({ line: itemNumber, message: `Couldn't read the amount of the item dated ${when.date} ${when.time}.`, text: amountText });
      continue;
    }
    const sign = match[1];
    const amountWord = [...amountLine.words].reverse().find((word) => /\d/.test(word.text));
    const green = amountWord?.green ?? null;
    let type: StatementRow["type"] | null = green === true ? "income" : green === false ? "expense" : null;
    const checks: string[] = [];
    const signType = sign === "+" ? "income" : sign ? "expense" : null;
    if (type === null) type = signType;
    else if (signType && signType !== type) checks.push("the sign and the colour disagree");
    if (type === null) {
      errors.push({ line: itemNumber, message: `Couldn't tell if the item dated ${when.date} ${when.time} is money in or out.`, text: amountText });
      continue;
    }
    const payee = cleanPayee(amountText.slice(0, match.index));
    const kind = kindLines
      .join(" ")
      .replace(OTHER_CURRENCY, "")
      .replace(/\s+/g, " ")
      .trim();
    const amountConfidence = Math.min(...amountLine.words.filter((word) => /\d/.test(word.text)).map((word) => word.confidence));
    if (amountConfidence < 75) checks.push("the amount was hard to read");
    if (!payee) checks.push("the payee was not read");

    // Overlapping screenshots show the same item twice: same minute, amount, direction and payee.
    const key = `${when.date} ${when.time}|${amount.toFixed(2)}|${type}|${payee.toLowerCase()}`;
    const seenOn = seen.get(key);
    if (seenOn !== undefined && seenOn !== line.page) {
      overlap += 1;
      continue;
    }
    seen.set(key, line.page);

    rows.push({
      line: itemNumber,
      date: when.date,
      type,
      amount,
      payee: payee || kind || "MariBank",
      note: [kind, when.time].filter(Boolean).join(" · "),
      ...(checks.length > 0 ? { check: `Check this row: ${checks.join("; ")}.` } : {}),
    });
  }
  return { rows, errors, cancelled, overlap };
}
