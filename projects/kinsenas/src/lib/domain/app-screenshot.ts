/**
 * Reads transaction lists from other bank and e-wallet apps (GCash, BDO and the like) out of OCR words. These
 * apps differ in wording, so this does not look for labels: an item is a line ending in a money amount, its
 * payee is the text before the amount (or the line just above), and its date is the nearest date below it in
 * the same item, else the last date header above it. Money in is "+" or green; money out is "-" or dark. Pure,
 * so tests feed made-up words.
 */
import { amountValue, groupScreenLines, type Line, type ScreenWord, type ScreenshotParse } from "./statement-screenshot";
import type { StatementError, StatementRow } from "./statement-formats";

export const APP_SCREENSHOT_LABEL = "Bank or e-wallet app screenshot (GCash, BDO and others)";

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", sept: "09", oct: "10", nov: "11", dec: "12",
};

/** A money amount at the end of a line: sign, currency (₱, P, PHP, Php) and 1,234.56, in either order. */
const AMOUNT_AT_END = /(?:^|\s)([+\-–—]?)\s*(₱|P(?:HP|hp)?\b|PHP)?\s*([+\-–—]?)\s*(\d{1,3}(?:[,.]\d{3})*[.,]\d{2}|\d+[.,]\d{2})\s*(?:PHP)?$/;
const SKIP = /\b(?:available|current|running|ending|total)?\s*balance\b|\bref(?:erence)?\.?\s*(?:no|number)\b/i;

type When = { date: string; time: string | null };

function year4(text: string): string {
  return text.length === 2 ? `20${text}` : text;
}

/** Dates as these apps print them: "Dec 12, 2026", "12 Dec 2026", "12/12/2026", "2026-12-12", with an optional time. */
export function findDate(text: string, fallbackYear: string): When | null {
  const clean = text.replace(/[|]/g, " ").replace(/\s+/g, " ").trim();
  const time = /(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?/.exec(clean);
  let hhmm: string | null = null;
  if (time) {
    let hours = Number(time[1]);
    const pm = time[3]?.toLowerCase() === "pm";
    if (time[3] && hours === 12) hours = pm ? 12 : 0;
    else if (pm) hours += 12;
    if (hours < 24 && Number(time[2]) < 60) hhmm = `${String(hours).padStart(2, "0")}:${time[2]}`;
  }
  const make = (y: string, m: string | undefined, d: string) => {
    const day = Number(d);
    if (!m || day < 1 || day > 31) return null;
    return { date: `${year4(y)}-${m}-${String(day).padStart(2, "0")}`, time: hhmm };
  };
  let match = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(clean);
  if (match) return make(match[3], MONTHS[match[1].slice(0, match[1].toLowerCase().startsWith("sept") ? 4 : 3).toLowerCase()], match[2]);
  match = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(clean);
  if (match) return make(match[3], MONTHS[match[2].slice(0, 3).toLowerCase()], match[1]);
  match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(clean);
  if (match) return make(match[1], match[2], match[3]);
  match = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(clean);
  if (match) {
    // Philippine apps write month first.
    const month = Number(match[1]);
    if (month >= 1 && month <= 12) return make(match[3], String(month).padStart(2, "0"), match[2]);
  }
  // "Dec 12" with no year, as a date header: the year comes from the screenshot's other dates.
  match = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})$/.exec(clean);
  if (match && MONTHS[match[1].slice(0, 3).toLowerCase()]) return make(fallbackYear, MONTHS[match[1].slice(0, 3).toLowerCase()], match[2]);
  return null;
}

function amountOf(text: string): { sign: string; value: number; index: number } | null {
  if (SKIP.test(text)) return null;
  const match = AMOUNT_AT_END.exec(text);
  if (!match) return null;
  const value = amountValue(match[4]);
  if (value === null) return null;
  // A plain number with no sign and no currency is too often an id or a count.
  if (!match[1] && !match[3] && !match[2]) return null;
  return { sign: (match[1] || match[3]).replace(/[–—]/, "-"), value, index: match.index };
}

function cleanPayee(text: string): string {
  return text.replace(/\s*(?:\.{2,}|…)\s*$/, "").replace(/^[^A-Za-z0-9*]+/, "").replace(/\s+/g, " ").trim();
}

/** True when the words hold at least one date and one signed or currency-marked amount. */
export function looksLikeAppList(words: ScreenWord[]): boolean {
  const lines = groupScreenLines(words);
  const year = String(new Date().getFullYear());
  return lines.some((line) => findDate(line.text, year)) && lines.some((line) => amountOf(line.text));
}

export function parseAppListWords(words: ScreenWord[], today = new Date()): ScreenshotParse {
  const lines = groupScreenLines(words);
  const years = lines.map((line) => /\b(20\d{2})\b/.exec(line.text)?.[1]).filter((y): y is string => Boolean(y));
  const fallbackYear = years[0] ?? String(today.getFullYear());
  const rows: StatementRow[] = [];
  const errors: StatementError[] = [];
  const seen = new Map<string, number>();
  let overlap = 0;
  let itemNumber = 0;
  const isAmount = (line: Line) => amountOf(line.text) !== null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const amount = amountOf(line.text);
    if (!amount) continue;
    itemNumber += 1;
    const samePage = (other: Line | undefined) => other !== undefined && other.page === line.page;
    // Payee: text before the amount, else the line above when it isn't a date or another item.
    let payee = cleanPayee(line.text.slice(0, amount.index));
    const above = lines[index - 1];
    let usedAbove = false;
    if ((!payee || findDate(payee, fallbackYear)) && samePage(above) && !isAmount(above) && !findDate(above.text, fallbackYear)) {
      payee = cleanPayee(above.text);
      usedAbove = true;
    }
    if (findDate(payee, fallbackYear)) payee = "";
    // Date: on this line, then below within the item, then the last date header above.
    let when = findDate(line.text.slice(0, amount.index), fallbackYear);
    const details: string[] = [];
    for (let below = index + 1; !when && below < Math.min(lines.length, index + 3); below += 1) {
      const next = lines[below];
      if (!samePage(next) || isAmount(next)) break;
      when = findDate(next.text, fallbackYear);
      if (!when && !SKIP.test(next.text)) details.push(next.text);
    }
    for (let back = index - (usedAbove ? 2 : 1); !when && back >= 0; back -= 1) {
      const previous = lines[back];
      if (!samePage(previous)) break;
      when = findDate(previous.text, fallbackYear);
    }
    if (!when) {
      errors.push({ line: itemNumber, message: "Couldn't find the date of this item.", text: line.text });
      continue;
    }
    const amountWord = [...line.words].reverse().find((word) => /\d/.test(word.text));
    const green = amountWord?.green ?? null;
    const checks: string[] = [];
    let type: StatementRow["type"];
    if (amount.sign === "+") type = "income";
    else if (amount.sign === "-") type = "expense";
    else if (green === true) type = "income";
    else {
      type = "expense";
      checks.push("money in or out was not shown, so it is read as money out");
    }
    if (amount.sign && green !== null && (amount.sign === "+") !== green) checks.push("the sign and the colour disagree");
    const confidence = Math.min(...line.words.filter((word) => /\d/.test(word.text)).map((word) => word.confidence));
    if (confidence < 75) checks.push("the amount was hard to read");
    if (!payee) checks.push("the payee was not read");
    const key = `${when.date} ${when.time ?? ""}|${amount.value.toFixed(2)}|${type}|${payee.toLowerCase()}`;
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
      amount: amount.value,
      payee: payee || "App transaction",
      note: [details.join(" "), when.time].filter(Boolean).join(" · "),
      ...(checks.length > 0 ? { check: `Check this row: ${checks.join("; ")}.` } : {}),
    });
  }
  return { rows, errors, cancelled: 0, overlap };
}
