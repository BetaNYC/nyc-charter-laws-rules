// The mayor's executive orders, from BetaNYC's archive (issue #133):
// https://github.com/BetaNYC/nyc-executive-orders. scripts/fetch-orders.js copies them into
// data/index/json/executive_orders.json. They are a separate list on purpose: `search` and
// get_section never look here, so law searches give what they gave before.

import { queryTerms, readIndexJson, searchLists, termRegExp, type Searchable, type SearchOutcome } from "./corpus.js";

export interface Order {
  /** The archive's id: "2026-EO-015", "2024-EEO-718" (emergency), "1966-EM-021" (a memorandum). */
  id: string;
  /** As the archive writes it: "015", "08", "1.37", "10B"; null when the page had none. */
  number: string | null;
  year: number;
  emergency: boolean;
  /** YYYY-MM-DD, or null when the archive could not read it. */
  signed: string | null;
  mayor: string;
  title: string | null;
  pdf: string | null;
  pdfPath: string | null;
  inEffect: boolean | null;
  quality: string;
  textSource: string | null;
  text: string;
}

/** `from` says it revoked, amended, … `to`. `matched` false: the archive could not match `to` to an order. */
export interface OrderLink {
  from: string;
  to: string;
  verb: string;
  partial: boolean;
  matched: boolean;
}

interface OrdersFile {
  source: { repository: string; commit: string; committedAt: string; copiedAt: string };
  counts: { eo: number; eo_pre1974: number };
  newest: string | null;
  links: OrderLink[];
  orders: Order[];
}

interface Entry extends Searchable {
  order: Order;
}

interface Loaded extends OrdersFile {
  entries: Entry[];
  byKey: Map<string, Order>;
}

// An id or number without case or leading zeros: "2026-EO-15" is 2026-EO-015, "8" is "08".
const key = (s: string) => s.trim().toUpperCase().replace(/(^|-)0+(?=\d)/g, "$1");

// One line, with plain quotes, so a phrase matches across the page's line breaks.
const flat = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** False for a title that is only the letterhead or the order's own number ("Executive Order No. 15"). */
export function usefulTitle(title: string | null): boolean {
  const t = (title ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return t !== "" && !/^(the|cityofnewyork|newyork|ny|officeofthemayor|mayor)+$/.test(t) && !/^(emergency)?executiveorder(no)?\d*$/.test(t);
}

/** The order's first words after its letterhead, number and date, word for word. */
export function opening(order: Order): string {
  const head = order.text.slice(0, 250);
  let rest = order.text;
  const label = /\b(?:order|memorandum)\s*(?:no|number)?[.:\s#]*(?:\d[^\n]*|[Il][Il\d ]*)\n/i.exec(head);
  if (label) rest = order.text.slice(label.index + label[0].length);
  const date = /^\s*(?:dated?:?\s*)?[A-Z][a-z]+\.? \d{1,2},? ?\d{4}\s*\n/i.exec(rest);
  if (date) rest = rest.slice(date[0].length);
  return flat(rest);
}

// What search weighs as the heading of an order with no useful title: its opening, up to the first "Whereas".
const subject = (o: Order) => opening(o).split(/\bwhereas\b/i)[0].slice(0, 200);

let loaded: Loaded | null = null;
function load(): Loaded {
  if (loaded) return loaded;
  const file = readIndexJson<OrdersFile>("the mayor's executive orders", "executive_orders.json");
  return (loaded = {
    ...file,
    entries: file.orders.map((order) => ({
      order,
      citation: orderName(order),
      heading: usefulTitle(order.title) ? flat(order.title!) : subject(order),
      text: flat(order.text),
    })),
    byKey: new Map(file.orders.map((o) => [key(o.id), o])),
  });
}

export function ordersInfo(): Omit<OrdersFile, "orders" | "links"> {
  const { source, counts, newest } = load();
  return { source, counts, newest };
}

const KINDS: Record<string, string> = {
  EO: "Executive Order",
  EEO: "Emergency Executive Order",
  EM: "Executive Memorandum",
  AM: "Administrative Memorandum",
};

/** "Executive Order 15 of 2026". */
export function orderName(o: Order): string {
  const kind = KINDS[o.id.split("-")[1]] ?? (o.emergency ? KINDS.EEO : "Order");
  return `${kind} ${o.number === null ? "with no number" : key(o.number)} of ${o.year}`;
}

export interface OrderFilter {
  mayor?: string;
  year?: number;
  number?: string;
  type?: "regular" | "emergency";
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** The archive's mayor for "Mamdani", "Mayor Eric Adams" or "DeBlasio"; throws, with the list, for anyone else. */
function findMayor(name: string): string {
  const mayors = [...new Set(load().orders.map((o) => o.mayor))];
  const found = mayors.find((m) => letters(name).endsWith(letters(m)));
  if (!found) throw new Error(`No mayor by that name in the archive. It has orders of: ${mayors.join(", ")}.`);
  return found;
}

/**
 * "No. 15", "EO 15" and "15" are number 15; "1.37" and "10B" stay. "15 of 2026" is also its year,
 * and "2026-EO-015" is that one order. Throws when there is no number in it.
 */
function readNumber(text: string): { number?: string; year?: number; id?: string } {
  const t = text.trim();
  if (/^\d{4}-[A-Za-z]+-\S+$/.test(t)) return { id: key(t) };
  const m = /^\D*?(\d+(?:\.\d+)?[A-Za-z]?)(?:\s*(?:,|\(|\bof\b|\s)\s*(\d{4})\)?)?$/i.exec(t);
  if (!m) throw new Error("'number' must be an order's number, such as '15', '1.37' or '10B'.");
  return { number: key(m[1]), ...(m[2] ? { year: Number(m[2]) } : {}) };
}

// Newest first. An order with no date goes after the dated ones of its year.
const newestFirst = (a: Order, b: Order) => b.year - a.year || (b.signed ?? "").localeCompare(a.signed ?? "");

function filtered(f: OrderFilter): Entry[] {
  const mayor = f.mayor === undefined ? undefined : findMayor(f.mayor);
  const asked = f.number === undefined ? {} : readNumber(f.number);
  return load().entries.filter(
    ({ order: o }) =>
      (mayor === undefined || o.mayor === mayor) &&
      (f.year === undefined || o.year === f.year) &&
      (asked.id === undefined || key(o.id) === asked.id) &&
      (asked.year === undefined || o.year === asked.year) &&
      (asked.number === undefined || (o.number !== null && key(o.number) === asked.number)) &&
      (f.type === undefined || o.emergency === (f.type === "emergency")),
  );
}

export function listOrders(f: OrderFilter): Order[] {
  return filtered(f).map((e) => e.order).sort(newestFirst);
}

// Every record is an executive order, so these words find nothing.
const NOISE = /\b(?:executive\s+)?orders?\b/gi;
// Orders say "there is hereby established"; people ask what was "created". Either word finds both.
const termPattern = (term: string) => (/^(?:creat|establish)/.test(term) ? /(?<![\p{L}\p{N}])(?:creat|establish)/iu : termRegExp(term));

/** Where the best sentence of `text` with every word starts: first one that also has two of the words side by side. */
function bestSentence(text: string, patterns: RegExp[]): { at: number; rank: 0 | 1 | 2 } {
  const pairs = patterns.slice(1).map((p, i) => new RegExp(`${patterns[i].source}[\\p{L}\\p{N}]*\\s+${p.source}`, "iu"));
  let first = -1;
  let at = 0;
  for (const sentence of text.split(/(?<=[.;:]) /)) {
    if (patterns.every((p) => p.test(sentence))) {
      if (pairs.some((p) => p.test(sentence))) return { at, rank: 0 };
      if (first < 0) first = at;
    }
    at += sentence.length + 1;
  }
  return first < 0 ? { at: -1, rank: 2 } : { at: first, rank: 1 };
}

export interface OrderHits extends Omit<SearchOutcome<Entry>, "results"> {
  /** `sentence`: where the first sentence with every word starts in `text`; -1 when none has, or for a phrase match. */
  results: (Entry & { sentence: number })[];
}

/**
 * The orders that hold the words, best first, with the law search's own matching and ranking. When the
 * words as typed are in no order, "executive order" and small words come out and the rest are matched
 * one by one, never as a phrase again: "executive order on housing" is about housing, not "on housing". In the
 * word fallback, an order with every word in one sentence comes before the rest, and two of them side
 * by side ("Mayor's Office") before that: nearly every order has "office", "mayor" and "established".
 */
export function searchOrders(query: string, f: OrderFilter): OrderHits {
  const words = flat(query);
  const list = [filtered(f)];
  const asTyped = searchLists(words, list, Infinity, termPattern);
  if (asTyped.mode === "phrase") return { ...asTyped, results: asTyped.results.map((e) => ({ ...e, sentence: -1 })) };
  const rest = words.replace(NOISE, " ");
  const found = queryTerms(rest).length ? searchLists(rest, list, Infinity, termPattern, false) : asTyped;
  const ranked = found.results.map((e) => ({ e, ...bestSentence(e.text, found.patterns) })).sort((a, b) => a.rank - b.rank);
  return { ...found, results: ranked.map(({ e, at }) => ({ ...e, sentence: at })) };
}

export function orderById(id: string): Order | undefined {
  return load().byKey.get(key(id));
}

/** Orders numbered under the one asked for: 1.1, 1.2, … for "1". Each extends or changes an emergency order. */
export function pointNumbers(f: OrderFilter): Order[] {
  if (f.number === undefined) return [];
  const { number, year } = readNumber(f.number);
  if (number === undefined) return [];
  return listOrders({ ...f, number: undefined }).filter((o) => o.number?.startsWith(`${number}.`) && (year === undefined || o.year === year));
}

/** What this order says it did to others, and what others say they did to it. */
export function orderLinks(o: Order): { to: OrderLink[]; by: OrderLink[] } {
  const { links } = load();
  return { to: links.filter((l) => l.from === o.id), by: links.filter((l) => l.to === o.id) };
}

/**
 * The archive matched it and lists it as revoking the order, not part of it. That is the archive's
 * reading, not a fact: Executive Order 49 of 2025 "revoked, except" two sections is listed this way.
 */
export const revokes = (l: OrderLink) => l.matched && !l.partial && l.verb !== "amended";

/**
 * True for a regular order that Executive Order 1 of 2026 revoked without naming it: "All Executive
 * Orders issued on or after September 26, 2024, and in effect on December 31, 2025, are hereby
 * revoked." (Its § 2 leaves emergency orders alone.) The archive's list has only orders that are
 * named. ponytail: one order, written in by hand; drop this when the archive's list covers it.
 */
export const SWEEP_ID = "2026-EO-001";
export function sweptAway(o: Order): boolean {
  return !o.emergency && o.signed !== null && o.signed >= "2024-09-26" && o.signed <= "2025-12-31";
}

/** BetaNYC's copy of the PDF, at the commit this copy came from. */
export function archivePdf(o: Order): string | null {
  const { repository, commit } = load().source;
  return o.pdfPath ? `${repository}/blob/${commit}/${o.pdfPath.split("/").map(encodeURIComponent).join("/")}` : null;
}

/** The City's or the Internet Archive's PDF. Null when there is none, or its address works only inside the City's network. */
export function sourcePdf(o: Order): string | null {
  return o.pdf && !/\.nycnet$/i.test(new URL(o.pdf).hostname) ? o.pdf : null;
}
