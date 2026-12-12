import { describe, expect, it } from "vitest";
import { findDate, looksLikeAppList, parseAppListWords } from "../lib/domain/app-screenshot";
import type { ScreenWord } from "../lib/domain/statement-screenshot";

// Made-up layouts in the style of e-wallet and bank app lists; every name and amount is invented.
function line(text: string, y: number, options: { page?: number; x?: number; green?: boolean | null; right?: string } = {}): ScreenWord[] {
  const words: ScreenWord[] = [];
  let x = options.x ?? 40;
  for (const part of text.split(" ").filter(Boolean)) {
    words.push({ text: part, x0: x, y0: y, x1: x + part.length * 12, y1: y + 20, confidence: 92, page: options.page ?? 0 });
    x += part.length * 12 + 10;
  }
  if (options.right) {
    let rx = 700;
    for (const part of options.right.split(" ")) {
      words.push({ text: part, x0: rx, y0: y, x1: rx + part.length * 12, y1: y + 20, confidence: 92, page: options.page ?? 0, green: /\d/.test(part) ? options.green ?? null : undefined });
      rx += part.length * 12 + 10;
    }
  }
  return words;
}

describe("dates in app lists", () => {
  it("reads the usual formats, with times", () => {
    expect(findDate("Dec 12, 2026 3:45 PM", "2026")).toEqual({ date: "2026-12-12", time: "15:45" });
    expect(findDate("12 Dec 2026, 09:05", "2026")).toEqual({ date: "2026-12-12", time: "09:05" });
    expect(findDate("12/03/2026", "2026")).toEqual({ date: "2026-12-03", time: null });
    expect(findDate("2026-12-03 12:10 AM", "2026")).toEqual({ date: "2026-12-03", time: "00:10" });
    expect(findDate("Dec 9", "2026")).toEqual({ date: "2026-12-09", time: null });
    expect(findDate("Sample Store", "2026")).toBeNull();
  });
});

describe("bank and e-wallet app screenshots", () => {
  it("reads rows with the date under the payee and signed amounts", () => {
    const words = [
      ...line("Transactions", 40),
      ...line("Sample Load Shop", 120, { right: "-₱100.00" }),
      ...line("Dec 12, 2026 3:45 PM", 150),
      ...line("Received from Sample Friend", 210, { right: "+₱1,250.00" }),
      ...line("Dec 11, 2026 9:02 AM", 240),
      ...line("Available balance", 300, { right: "₱5,000.00" }),
    ];
    expect(looksLikeAppList(words)).toBe(true);
    const parse = parseAppListWords(words);
    expect(parse.errors).toEqual([]);
    expect(parse.rows.map(({ date, type, amount, payee, note, check }) => ({ date, type, amount, payee, note, check }))).toEqual([
      { date: "2026-12-12", type: "expense", amount: 100, payee: "Sample Load Shop", note: "15:45", check: undefined },
      { date: "2026-12-11", type: "income", amount: 1250, payee: "Received from Sample Friend", note: "09:02", check: undefined },
    ]);
  });

  it("uses a date header above the rows, colour for direction, and flags an unsigned amount", () => {
    const words = [
      ...line("Dec 10, 2026", 60),
      ...line("SAMPLE POS PURCHASE", 110, { right: "PHP 320.50", green: false }),
      ...line("SAMPLE INSTAPAY IN", 170, { right: "PHP 2,000.00", green: true }),
    ];
    const parse = parseAppListWords(words);
    expect(parse.rows.map(({ date, type, amount, check }) => ({ date, type, amount, check: Boolean(check) }))).toEqual([
      { date: "2026-12-10", type: "expense", amount: 320.5, check: true },
      { date: "2026-12-10", type: "income", amount: 2000, check: false },
    ]);
    expect(parse.rows[0].check).toMatch(/money in or out was not shown/);
  });

  it("counts a row shown in two overlapping screenshots once", () => {
    const shot = (page: number) => [
      ...line("Sample Water Co", 100, { page, right: "-₱450.00" }),
      ...line("Dec 08, 2026 11:00 AM", 130, { page }),
    ];
    const parse = parseAppListWords([...shot(0), ...shot(1)]);
    expect(parse.rows).toHaveLength(1);
    expect(parse.overlap).toBe(1);
  });

  it("reports an item with no date", () => {
    const parse = parseAppListWords(line("Sample Shop", 100, { right: "-₱10.00" }));
    expect(parse.rows).toEqual([]);
    expect(parse.errors[0].message).toMatch(/date/);
  });
});
