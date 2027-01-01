// Tool table and dispatch for the MCP server.
//
// Kept out of index.ts so tests can import TOOLS/callTool without index.ts's
// top-level `server.connect(new StdioServerTransport())` side effect.

import { readFileSync } from "fs";
import { z } from "zod";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import {
  searchWithFallback,
  getSection,
  listTitles,
  getTitle,
  findTitle,
  sharesCitation,
  siteUrl,
  namesTitle,
  getVersions,
  fullCitation,
  titleHeadings,
  hasTitles,
  isEmptyQuery,
  type Corpus,
  type SearchMode,
  type Section,
} from "./corpus.js";
import {
  archivePdf,
  listOrders,
  opening,
  orderById,
  orderLinks,
  orderName,
  ordersInfo,
  pointNumbers,
  revokes,
  searchOrders,
  sourcePdf,
  SWEEP_ID,
  sweptAway,
  usefulTitle,
  type Order,
  type OrderLink,
} from "./orders.js";
import { createBetanycTools, annotateTools, toolError, provenance, type ObjectJsonSchema } from "./betanyc-tools.js";
import { PACKAGE_VERSION } from "./version.js";

/**
 * whats_changed, about_betanyc and about_data, the three tools BetaNYC adds to each of its MCP
 * servers (betanyc-ai-workspace platform/system/whats-changed-standard.md § 7 and
 * about-data-standard.md). betanyc-tools.ts is a copy of the workspace's canonical file: never
 * edit it here. WHATS-CHANGED.md and DATA-SOURCES.json ship in the npm package (package.json
 * `files`), one level above dist/. Their links go to GitHub.
 *
 * How current each source is comes from the index this server is actually serving: the
 * `indexedAt` time build-index.js writes into versions.json for each document (hooks below).
 * A missing or unreadable index makes the hook throw, which about_data reports as unavailable.
 * `dataSourcesText` is for tests.
 */
export function makeBetanycTools(opts: { dataSourcesText?: string } = {}) {
  return createBetanycTools({
    serverName: "nyc-charter-laws-rules",
    version: PACKAGE_VERSION,
    repoUrl: "https://github.com/BetaNYC/nyc-charter-laws-rules",
    whatsChangedPath: new URL("../WHATS-CHANGED.md", import.meta.url),
    dataSourcesPath: new URL("../DATA-SOURCES.json", import.meta.url),
    ...(opts.dataSourcesText !== undefined ? { dataSourcesText: opts.dataSourcesText } : {}),
    freshness: {
      charter_indexed: () => getVersions().charter?.indexedAt ?? null,
      admin_code_indexed: () => getVersions().admin_code?.indexedAt ?? null,
      rules_indexed: () => getVersions().rules?.indexedAt ?? null,
      executive_orders_copied: () => ordersInfo().source.copiedAt,
    },
  });
}

const betanyc = makeBetanycTools();


// The disclaimer goes once in the server instructions (SERVER_INSTRUCTIONS) and at the end
// of every answer (withFooter), not in each tool description (issue #48).

export const FOOTER = `
---
⚠️ **This information is for research and informational purposes only and does not constitute legal advice.** NYC laws and rules are amended frequently — always verify the current text at https://codelibrary.amlegal.com/codes/newyorkcity/latest/overview before acting on any information. For the latest rules information, see https://rules.cityofnewyork.us. For legal matters, consult a licensed attorney.

**Official disclaimer from American Legal Publishing:** The Codes and other documents that appear on this site may not yet reflect the most current legislation or rules adopted by the City. In addition, certain textual errors and omissions may temporarily exist, resulting from problems in the source database provided to American Legal and from which this website was created. Although these errors and omissions are being corrected, any user discovering any such error is invited to contact the publisher at NYC.editor@amlegal.com or 800-445-5588 and/or the NYC Law Department at NYCCodeRulesCharter@law.nyc.gov.

Built by BetaNYC (https://beta.nyc). Feedback and improvements welcome — file a GitHub issue at https://github.com/BetaNYC/nyc-charter-laws-rules.`.trim();

/** The server's MCP instructions, sent once per connection (index.ts): the full disclaimer
 * (#25), then the shared module's instructions (call about_data for where the data comes from
 * and how current it is, about_betanyc for who built the server, whats_changed for fixes). */
export const SERVER_INSTRUCTIONS = `${FOOTER}\n\n${betanyc.instructions}`;

// One line that rides every response once the full footer has been sent
// (issue #25). It must keep the words "legal advice": the regression test
// checks every response in every mode for them.
export const COMPACT_FOOTER =
  "⚠️ Not legal advice. Verify at https://codelibrary.amlegal.com/codes/newyorkcity/latest/overview.";

// NYC_CLR_FOOTER chooses how much of the disclaimer each response carries:
//   full-then-compact (default)  full FOOTER on the first response after the
//                                server process starts, COMPACT_FOOTER after
//   full                         full FOOTER on every response (the behavior
//                                through 0.3.x)
// MCP tells a server nothing about where a chat begins, so "first" means first
// in this process's lifetime. The full text also goes out once per connection
// as the server's `instructions` (index.ts), whatever the mode.
export const FOOTER_ENV = "NYC_CLR_FOOTER";
export const FOOTER_MODES = ["full-then-compact", "full"] as const;
export type FooterMode = (typeof FOOTER_MODES)[number];
export const DEFAULT_FOOTER_MODE: FooterMode = "full-then-compact";

// An unset or blank value is the default. An unrecognized value falls back to
// `full` (more disclaimer, never less) and comes back with a warning for
// index.ts to print to stderr at startup (stdout carries the protocol).
export function resolveFooterMode(
  env: NodeJS.ProcessEnv = process.env
): { mode: FooterMode; warning?: string } {
  const raw = env[FOOTER_ENV]?.trim();
  if (!raw) return { mode: DEFAULT_FOOTER_MODE };
  const value = raw.toLowerCase();
  if ((FOOTER_MODES as readonly string[]).includes(value)) {
    return { mode: value as FooterMode };
  }
  // An unrecognized value errs toward more disclaimer, never less (#25).
  return {
    mode: "full",
    warning:
      `nyc-charter-laws-rules: ${FOOTER_ENV}="${raw}" is not one of ` +
      `${FOOTER_MODES.join(", ")}; using full.`,
  };
}

const initialFooter = resolveFooterMode();
export const FOOTER_WARNING = initialFooter.warning;
let footerMode: FooterMode = initialFooter.mode;
let fullFooterSent = false;

// Test hook: re-read the mode from `env` and forget that the full footer has
// been sent, as if the server process had just started.
export function resetFooterState(env: NodeJS.ProcessEnv = process.env): void {
  footerMode = resolveFooterMode(env).mode;
  fullFooterSent = false;
}

// The disclaimer on whats_changed and about_betanyc. They answer about the server, not from
// the law text, so they do not use up the full footer meant for the first law answer: in
// the default mode they end with the one-line footer, in `full` mode with the full one. The
// standard lets a server append to their text but never change their structuredContent
// (whats-changed-standard.md § 7, "A server's own wrapper").
export function sharedToolFooter(): string {
  return footerMode === "full" ? FOOTER : COMPACT_FOOTER;
}

function withFooter(text: string): string {
  if (footerMode === "full" || !fullFooterSent) {
    fullFooterSent = true;
    return `${text}\n\n${FOOTER}`;
  }
  return `${text}\n\n${COMPACT_FOOTER}`;
}

// Anything the caller sent that an answer repeats back (a query, a citation, a key or tool
// name) goes through echo() first: one line, at most ECHO_MAX characters, ending "…" when cut.
// Before this a 5,000-character query, or one carrying fake stack-trace lines, came back
// whole. The first non-empty line is kept; control and format characters become spaces.
export const ECHO_MAX = 100;
export function echo(value: unknown, max = ECHO_MAX): string {
  const text = typeof value === "string" ? value : String(value);
  const lines = text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((l) => l.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const out = (lines[0] ?? "") + (lines.length > 1 ? " …" : "");
  const cp = [...out];
  return cp.length > max ? `${cp.slice(0, max - 1).join("").trimEnd()}…` : out;
}

// At most this many unknown parameter names are listed back; the rest are counted.
const MAX_ECHOED_KEYS = 5;

// Reject unknown keys loudly (issue #19). Zod strips them by default, so an
// invented parameter used to be dropped and the tool answered a different
// question with real, correctly formatted data. The message names the offending
// key AND this tool's accepted keys, so the caller can correct itself.
function parseArgs<T extends z.ZodRawShape>(
  toolName: string,
  shape: T,
  args: unknown
): z.infer<z.ZodObject<T, "strict">> {
  const parsed = z.object(shape).strict().safeParse(args ?? {});
  if (parsed.success) return parsed.data;
  const bad = parsed.error.issues.flatMap((i) =>
    i.code === "unrecognized_keys" ? i.keys : []
  );
  const accepted = Object.keys(shape);
  if (bad.length === 0) {
    // A plain sentence per problem, not zod's JSON (issue #46).
    // zod's enum message ends with the value received, which can be any length: that case is
    // written here, with the value through echo(). Other messages hold no caller text.
    const problems = parsed.error.issues.map((i) => {
      const key = echo(i.path.join(".") || "arguments");
      if (i.code === "invalid_type" && i.received === "undefined") return `'${key}' is required`;
      if (i.code === "invalid_enum_value") {
        return `'${key}' must be one of ${i.options.map((o) => `'${String(o)}'`).join(", ")}, not '${echo(i.received)}'`;
      }
      return `'${key}': ${echo(i.message)}`;
    });
    throw new Error(
      `${toolName} was called with bad parameters: ${problems.join("; ")}. ` +
        `Accepted parameters: ${accepted.join(", ") || "none"}. Fix them and call again.`
    );
  }
  const named = bad.slice(0, MAX_ECHOED_KEYS).map((k) => `'${echo(k)}'`).join(", ");
  const others = bad.length > MAX_ECHOED_KEYS ? ` and ${bad.length - MAX_ECHOED_KEYS} more` : "";
  throw new Error(
    `${toolName} does not accept ${named}${others}. ` +
      (accepted.length
        ? `Accepted parameters: ${accepted.join(", ")}. `
        : `${toolName} takes no parameters. `) +
      "Unrecognized parameters are rejected rather than ignored: dropping one " +
      "would return real, correctly formatted results for a different question."
  );
}

// First line of a search response whose query did not match as typed
// (issue #30). The response must never quietly answer a different question
// (the principle behind #19), so it says which terms it searched for and,
// when it widened to partial matches, that it did. The word fallback sorts by
// score alone (corpus.ts termScore), so a section with every term is not
// necessarily listed first: the line says "no section matched every term" only
// when none in the documents searched does (allTermTotal 0), not when none of
// them made this page.
export function searchNotice(
  mode: SearchMode,
  terms: string[],
  allTermTotal: number
): string | null {
  const list = echo(terms.join(", "));
  if (mode === "all-terms") {
    return `No section contains the exact query; showing sections containing all of: ${list}.`;
  }
  if (mode === "some-terms") {
    if (allTermTotal === 0) {
      return `No section matched every term; showing sections matching some of: ${list}.`;
    }
    return `No section contains the exact query; showing the best matches for some or all of: ${list}.`;
  }
  return null;
}

const sections = (n: number) => (n === 1 ? "1 section" : `${n} sections`);
const isAre = (n: number) => (n === 1 ? "is" : "are");

// The count line after a search's results (issue #42). For a phrase match, how many sections
// matched in all. When search fell back to single terms (issue #30), a section with any one
// term counts as a match, so a plain total would be mostly noise ("Showing 10 of 1526"): it
// says how many contain every term and how many of those are shown, then separately how many
// contain only some, and does not point at a higher limit for those. It never says the
// every-term sections come first, or that the others are worse: under the word ranking a section
// with fewer, rarer terms in its heading can rank above one with every term.
export function searchCountLine(o: {
  mode: SearchMode;
  shown: number;
  allTermResults: number;
  total: number;
  allTermTotal: number;
  limit: number;
}): string | null {
  const raise = o.limit < 50 ? "raise limit (max 50), " : "";
  if (o.mode === "phrase") {
    return o.total > o.shown
      ? `Showing ${o.shown} of ${o.total} matching sections, best first. To see others, ${raise}narrow the query, or search one corpus.`
      : null;
  }
  const lines: string[] = [];
  const all = o.allTermTotal;
  const allShown = o.allTermResults;
  // Every-term matches: said when some are not shown, or when partial matches are shown
  // beside them (so the reader can tell the two apart).
  if (all > 0 && (allShown < all || o.mode === "some-terms")) {
    const contain = all === 1 ? "1 section contains every term" : `${all} sections contain every term`;
    const which =
      allShown === all ? (all === 1 ? "it is shown" : "all are shown")
      : allShown === 0 ? (all === 1 ? "it does not rank in this list" : "none of them ranks in this list")
      : `${allShown} of them ${isAre(allShown)} shown`;
    const more = allShown < all ? ` To see more of them, ${raise}narrow the query, or search one corpus.` : "";
    lines.push(`${contain}; ${which}.${more}`);
  }
  const partial = o.total - all;
  const partialShown = o.shown - allShown;
  if (partial > 0) {
    const who = all === 0
      ? `${sections(partial)} contain${partial === 1 ? "s" : ""} some of the terms`
      : `${partial === 1 ? "1 other section contains" : `${partial} other sections contain`} only some of the terms`;
    lines.push(
      partialShown === 0
        ? `${who} and ${isAre(partial)} not shown.`
        : `${who}; ${partialShown === partial ? (partial === 1 ? "it is shown" : "all are shown") : `the ${partialShown} shown ${isAre(partialShown)} the best-ranked of those`}. ` +
            "Fewer, more specific keywords usually find better ones."
    );
  }
  return lines.length ? lines.join(" ") : null;
}

// Where each document comes from, read from DATA-SOURCES.json (which ships with the package)
// so the line in each answer says what about_data says (issues #40, #41).
type DocSource = { id: string; title: string; source_name: string; changes: { changed: boolean }; publisher: { name: string }; verify_at: string };
const SOURCES_BY_ID = Object.fromEntries(
  (JSON.parse(readFileSync(new URL("../DATA-SOURCES.json", import.meta.url), "utf8")).sources as DocSource[]).map((src) => [src.id, src])
);
const SOURCES = Object.fromEntries(
  Object.entries(SOURCES_BY_ID).map(([id, src]) => [id.replace(/-/g, "_"), src])
) as Record<Corpus, DocSource>;

const ALL_CORPORA: Corpus[] = ["charter", "admin_code", "rules"];

// "Searched: the New York City Charter and the Administrative Code." for a not-found answer,
// so it says where the server looked, not only that it found nothing.
function searchedLine(corpora: Corpus[]): string {
  const names = corpora.map((c) => `the ${SOURCES[c].title}`);
  const list = names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Searched: ${list}.`;
}

// The publisher's own "current through" line from the XML (versions.json currentThrough),
// exactly as the publisher gives it, trailing comma included ("…November 10, 2026,"), as
// get_version shows it. Only line breaks and runs of spaces become one space, so it stays on
// one line. Null when the index has none.
export function currentThrough(c: Corpus): string | null {
  const raw = getVersions()[c]?.currentThrough;
  if (typeof raw !== "string") return null;
  const line = raw.replace(/\s+/g, " ").trim();
  return line || null;
}

// What BetaNYC did to the law text, for the source line of an answer from it (round 2 of the
// #49 review). about_data says each document was modified (DATA-SOURCES.json `changes`), so
// the answer says so too, in the shared module's words, instead of naming only the publisher.
// One line, kept in step with DATA-SOURCES.json's `changes.detail` and `known_gaps`.
export const CONVERSION_DETAIL =
  "converted by BetaNYC from the publisher's bulk XML files: line breaks are collapsed, so tables run together; " +
  "the publisher's editing markers are removed and character codes decoded; " +
  "math signs and Greek letters set in the old Symbol font are changed to the characters the font shows (³ to ≥) where BetaNYC has checked them; " +
  "citations are worked out by BetaNYC from headings and can be wrong or cut short";
export const SNIPPET_CHARS = 400;
export const SNIPPET_DETAIL = `; search snippets are cut at ${SNIPPET_CHARS} characters`;

// How much of the text before the first match a snippet keeps (issue #95).
export const SNIPPET_LEAD = 100;
const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * At most SNIPPET_CHARS characters of a section's text, around the first match of any of
 * `patterns` (issue #95), with "…" where text is left out. Through 0.7.x a snippet was always the
 * first 400 characters, so a match further in did not show. The snippet starts up to SNIPPET_LEAD
 * characters before the match, at the start of a word, and no later than the last full window of
 * the text. A match only in the heading or citation, or none found, gives the opening, as before.
 */
export function snippet(text: string, patterns: RegExp[], max = SNIPPET_CHARS): string {
  if (text.length <= max) return text;
  let at = -1;
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  let start = 0;
  if (at > SNIPPET_LEAD) {
    start = Math.min(at - SNIPPET_LEAD, text.length - max);
    if (!/\s/.test(text[start - 1])) {
      const space = text.slice(start, at).search(/\s/);
      if (space >= 0) start += space + 1;
    }
    if (isLow(text.charCodeAt(start))) start++;
  }
  let end = Math.min(text.length, start + max);
  if (end < text.length && isHigh(text.charCodeAt(end - 1))) end--;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

// get_section's text in parts (issue #95). BC 722 and RS 18-1 run 80,000 to 110,000 characters,
// and clients that cap a tool's answer cut them off. About 2% of sections are longer than the
// default part; the rest come whole, as before.
export const DEFAULT_MAX_CHARS = 20_000;
export const MIN_MAX_CHARS = 1_000;
export const MAX_MAX_CHARS = 100_000;

/**
 * The part of `text` from `offset`, at most `max` characters, ending after a space when there is
 * one in the last fifth (so a word is not cut in two), and never inside a surrogate pair. `end` is
 * the offset of the next part. Following each part's `end` gives back the whole text.
 */
export function textPart(text: string, offset: number, max: number): { part: string; end: number } {
  let end = Math.min(text.length, offset + max);
  if (end < text.length) {
    const space = text.slice(offset, end).search(/\s\S*$/);
    if (space >= 0 && space >= Math.floor(max * 0.8)) end = offset + space + 1;
    else if (isHigh(text.charCodeAt(end - 1))) end--;
  }
  return { part: text.slice(offset, end), end };
}

// The line before a part of a section's text, or null when the whole text is shown.
export function partLine(length: number, offset: number, end: number): string | null {
  if (offset > 0 && offset >= length) {
    return `Nothing at offset ${offset}: the text has ${length} characters. Call again with a smaller offset.`;
  }
  if (offset === 0 && end >= length) return null;
  const more = end < length ? ` Call again with offset ${end} for the next part.` : "";
  return `Showing characters ${offset + 1} to ${end} of ${length}.${more}`;
}

// "admin_code or rules"; "charter, admin_code or rules".
const orList = (items: string[]) => (items.length < 3 ? items.join(" or ") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`);

// "text": an answer from the converted law text (search, get_section, list_titles, get_title).
// "snippets": the same, with search snippets. "dates": get_version, which reports the index's
// dates and counts, not law text, so its lines name the source plainly.
type SourceUse = "text" | "snippets" | "dates";

// Per document an answer came from: the source, its publisher, the date of this server's copy
// (indexedAt in versions.json: when the copy was built, which moves only when the text
// changed), and a link to the official code library, where a person can check the text. For
// law text, the line first says BetaNYC modified it and how (provenance's changedByBetanyc),
// and names the publisher's copy as the official record. Then, on its own labeled line, the
// publisher's "current through" line, when the index has one. The index holds no date the
// source was last checked, so none is shown.
export function sourceLines(corpora: Iterable<Corpus>, use: SourceUse = "text"): string {
  const versions = getVersions();
  return [...new Set(corpora)]
    .map((c) => {
      const modified = use !== "dates" && SOURCES[c].changes.changed;
      const line = provenance({
        sourceName: SOURCES[c].source_name,
        publisher: SOURCES[c].publisher.name,
        sourceUrl: SOURCES[c].verify_at,
        kind: "snapshot",
        asOf: versions[c]?.indexedAt ?? null,
        ...(modified
          ? { changedByBetanyc: { kind: "modified-by-betanyc" as const, detail: CONVERSION_DETAIL + (use === "snippets" ? SNIPPET_DETAIL : "") } }
          : {}),
      }).text;
      const through = currentThrough(c);
      return through ? `${line}\nThe publisher's own "current through" line for it, as given: "${through}"` : line;
    })
    .join("\n");
}

// A body, then its source lines, then the disclaimer.
function answer(text: string, corpora: Iterable<Corpus>, use: SourceUse = "text") {
  return { content: [{ type: "text" as const, text: withFooter(`${text}\n\n${sourceLines(corpora, use)}`) }] };
}

// The heading of the title a record is in ("Title 15: Department of Environmental Protection"),
// when the index has it (issue #59).
function titleName(s: { corpus: Corpus; titleNumber?: string }): string | undefined {
  return s.titleNumber ? titleHeadings(s.corpus).get(s.titleNumber) : undefined;
}

// " [id 0-0-0-157590]" after a record whose full citation another record of its document has
// (issue #121), so get_section can fetch it with `id`; "" for every other record.
function idTag(s: Section): string {
  return sharesCitation(s) ? ` [id ${s.id}]` : "";
}

// Rules lists (list_titles, get_title) name each title once, on its own line before its first
// chapter, with a blank line before it (issue #59): every Rules title has its own Chapter 1, and
// a title is an agency's. An item with no `titleHeading` never starts a title. Other documents'
// lists are one line per item, as before.
export function withTitleLines(
  corpus: Corpus,
  items: { line: string; title: string | null; titleHeading: string | null }[],
): string {
  if (corpus !== "rules") return items.map((i) => i.line).join("\n");
  const out: string[] = [];
  let last: string | null = null;
  for (const i of items) {
    if (i.titleHeading && i.title !== last) {
      if (out.length) out.push("");
      out.push(i.titleHeading);
      last = i.title;
    }
    out.push(i.line);
  }
  return out.join("\n");
}

// Lists (issue #42): a page of `items` and a line saying which part of how many it is, and
// how to get the rest. No line when everything fits on the first page.
export const MAX_CANDIDATES = 25;
export function page<T>(items: T[], offset: number, limit: number): { shown: T[]; note: string | null } {
  const shown = items.slice(offset, offset + limit);
  if (offset === 0 && shown.length === items.length) return { shown, note: null };
  if (shown.length === 0) {
    return { shown, note: `Nothing at offset ${offset}: there are ${items.length} in all. Call again with a smaller offset.` };
  }
  const end = offset + shown.length;
  const more = end < items.length ? ` Call again with offset ${end} for the next ones.` : "";
  return { shown, note: `Showing ${offset + 1} to ${end} of ${items.length}.${more}` };
}

// ---------------------------------------------------------------- executive orders (issue #133)

const ORDERS_COMPACT_FOOTER = "⚠️ Not legal advice. This is BetaNYC's copy of the City's orders. Check the PDF.";
const ORDERS_DETAIL =
  "collected the PDFs and read most of them with software, since they are scans, so words can be wrong; " +
  "moved scan stamps and letterhead marks out of the text; worked out the mayor from the year, and which order changed which from the orders' own words";

// Like the law answers, every orders answer ends with its source and a disclaimer. The one-line
// disclaimer names the PDF. It is the only one here in every footer mode: FOOTER is about American
// Legal Publishing's text, which these are not.
function ordersAnswer(text: string) {
  const { source, newest, counts } = ordersInfo();
  const about =
    `The City's own executive orders, collected by BetaNYC from the City's Government Publications Portal (https://a860-gpp.nyc.gov), the Mayor's Office pages on nyc.gov, and old nyc.gov pages saved by the Internet Archive. BetaNYC's copy: ${source.repository}\n` +
    `The newest order in this copy is dated ${newest ?? "unknown"}. Later orders are not here. The copy was made on ${source.copiedAt.slice(0, 10)} and holds ` +
    `${counts.eo} orders from 1974 on and ${counts.eo_pre1974} from before 1974.`;
  const line = provenance({
    sourceName: "Mayoral executive orders, PDFs",
    publisher: "New York City Office of the Mayor",
    sourceUrl: SOURCES_BY_ID["executive-orders"].verify_at,
    kind: "snapshot",
    asOf: source.copiedAt,
    changedByBetanyc: { kind: "modified-by-betanyc", detail: ORDERS_DETAIL },
  }).text;
  return { content: [{ type: "text" as const, text: `${text}\n\n${about}\n${line}\n\n${ORDERS_COMPACT_FOOTER}` }] };
}

const signedText = (o: Order) => (o.signed ? `signed ${o.signed}` : `signing date not known, filed under ${o.year}`);
const orderLine = (o: Order) => `[${o.id}] ${orderName(o)}, Mayor ${o.mayor}, ${signedText(o)}`;

// The archive's title, or the order's own first words when the title is missing or only its letterhead or number.
function orderTitle(o: Order): string {
  if (usefulTitle(o.title)) return `Title: ${o.title!.replace(/\s+/g, " ")}`;
  const words = opening(o);
  return words ? `No title in the archive. It opens: "${words.length > 200 ? `${words.slice(0, 200).trimEnd()}…` : words}"` : "No title in the archive.";
}

const linkWord = (l: OrderLink) => (l.partial && l.verb !== "amended" ? `${l.verb} in part` : l.verb);
const linked = (id: string) => {
  const o = orderById(id);
  return o ? `${orderName(o)}, Mayor ${o.mayor}, ${signedText(o)} [${o.id}]` : id;
};

// Only what the archive lists or an order's text says. Never "in force" from silence, and never that
// a listed revocation covers the whole order: a later order can keep some parts.
function inEffectLine(o: Order, by: OrderLink[]): string {
  const ids = new Set(by.filter(revokes).map((l) => l.from));
  const lines: string[] = [];
  if (o.inEffect === false) lines.push("the archive marks this order as not in effect.");
  if (o.inEffect === true) lines.push("the archive marks this order as in effect, as of this copy. Check for later orders.");
  if (ids.size) {
    lines.push(`the archive lists this order as ${by.filter(revokes).map((l) => `${l.verb} by ${linked(l.from)}`).join("; ")}. A later order can keep some parts, so read ${[...ids].join(" and ")} before you say what is still in effect.`);
  }
  if (sweptAway(o)) {
    lines.push(`${linked(SWEEP_ID)} says it revokes the executive orders issued on or after September 26, 2024 and in effect on December 31, 2025, without naming them. This order was signed in that time. A later order can bring back some parts, so read ${SWEEP_ID} and later orders.`);
  }
  if (lines.length) return `In effect: ${lines.join(" Also, ")}`;
  if (o.emergency) return "In effect: not known. The archive does not track how long an emergency order lasts, and later orders often extend them. Do not say it is in force.";
  if (by.some((l) => l.verb !== "amended")) return "In effect: not known. The archive does not say. It lists a later order that may revoke some or all of this one: see the later orders listed here, and read them.";
  return "In effect: not known. The archive does not say, and it lists no later order that revokes this one. That does not mean it is still in force.";
}

function linkLines(o: Order): string {
  const { to, by } = orderLinks(o);
  const lines = (rows: OrderLink[], id: (l: OrderLink) => string) =>
    rows.map((l) => `- ${linkWord(l)}: ${linked(id(l))}${l.matched ? "" : " (not confirmed)"}`).join("\n");
  return [
    to.length ? `Orders the archive lists this one as changing:\n${lines(to, (l) => l.to)}` : "Orders the archive lists this one as changing: none found.",
    by.length ? `Later orders the archive lists as changing this one:\n${lines(by, (l) => l.from)}` : "Later orders the archive lists as changing this one: none found. The list can miss some.",
    `BetaNYC's software found these links in the orders' words. An order that revokes another can keep some parts of it, so read the later order.${[...to, ...by].some((l) => !l.matched) ? ' "Not confirmed" means it could not match the words to an order in its list.' : ""}`,
  ].join("\n");
}

const QUALITY: Record<string, string> = {
  clean: "the archive found no sign of trouble",
  "minor-noise": "a few stray marks or misread words",
  "needs-review": "the text may have errors or missing pages",
};
function qualityLine(o: Order): string {
  if (!o.text.trim()) return "The archive has no text for this order. Read the PDF.";
  const read = o.textSource === "born-digital" ? "Text copied from the PDF." : "Text read from a scan by software.";
  return `${read} The archive's quality label: ${o.quality}${QUALITY[o.quality] ? ` (${QUALITY[o.quality]})` : ""}. Check the PDF before you quote it.`;
}

function pdfLines(o: Order): string {
  const source = sourcePdf(o);
  const copy = archivePdf(o);
  // Every pre-1974 order is a few pages of a bound volume.
  const volume = o.pdfPath?.includes("/volumes/") ? " (a bound volume of many orders: look for this one by its date or number)" : "";
  return [
    source ? `Source PDF: ${source}${volume}` : "Source PDF: the archive has no public link for this one.",
    copy ? `BetaNYC's copy of the PDF: ${copy}` : null,
  ].filter(Boolean).join("\n");
}

// Each tool's parameters, written once (issue #22). parseArgs() validates calls against them
// and inputSchema() turns them into the JSON Schema that tools/list advertises, so the two
// cannot drift. Strict on purpose (issue #19): see parseArgs().
const CORPUS = z.enum(["charter", "admin_code", "rules"]);
const SHAPES = {
  search: {
    query: z.string().describe("Keywords or an exact phrase (short keyword queries work best)"),
    corpus: z.enum(["charter", "admin_code", "rules", "all"]).optional().describe("Which document to search (default: all)"),
    limit: z.number().int().min(1).max(50).optional().describe("Max results to return (default 10, max 50)"),
  },
  get_section: {
    citation: z.string().describe("Section citation or heading; a Rules citation with its title ('15 RCNY § 1-01'); may name its book ('NYC Charter § 1133') or a part ('§ 1133(b)(1)')"),
    corpus: CORPUS.optional().describe("Which document to look in (default: all three)"),
    max_chars: z.number().int().min(MIN_MAX_CHARS).max(MAX_MAX_CHARS).optional().describe(`Most characters of text per answer (default ${DEFAULT_MAX_CHARS}, ${MIN_MAX_CHARS} to ${MAX_MAX_CHARS}); longer text comes in parts`),
    offset: z.number().int().min(0).optional().describe("Where to start: characters into a section's text, or matches into a list (default 0)"),
    id: z.string().optional().describe("The '[id …]' a list gives, to get one of several records that share a citation"),
  },
  list_titles: {
    corpus: CORPUS.describe("Which document to list"),
    limit: z.number().int().min(1).max(1000).optional().describe("Max titles to return (default 200, max 1000)"),
    offset: z.number().int().min(0).optional().describe("How many to skip, to get the next page (default 0)"),
  },
  get_title: {
    corpus: CORPUS.describe("Which document"),
    title: z.string().describe("A chapter ('Chapter 11'), or in the Administrative Code and the Rules a title ('Title 6') or both ('Title 15, Chapter 18'), or any label list_titles gives ('Title 24, New York City Health Code')"),
    limit: z.number().int().min(1).max(1000).optional().describe("Max records to return (default 200, max 1000)"),
    offset: z.number().int().min(0).optional().describe("How many to skip, to get the next page (default 0)"),
  },
  get_version: {},
  search_executive_orders: {
    query: z.string().optional().describe("Words or a phrase to look for; leave out to list orders, newest first"),
    mayor: z.string().optional().describe("Last name, such as 'Mamdani' or 'de Blasio'"),
    year: z.number().int().min(1900).max(2200).optional().describe("Year signed"),
    number: z.string().optional().describe("The order's number as text: '15', '1.37', '10B'"),
    type: z.enum(["regular", "emergency"]).optional().describe("Default: both"),
    limit: z.number().int().min(1).max(50).optional().describe("Max orders to return (default 10, max 50)"),
    offset: z.number().int().min(0).optional().describe("How many to skip, to get the next page (default 0)"),
  },
  get_executive_order: {
    id: z.string().describe("The order's ID, in brackets in search_executive_orders: '2026-EO-015', or '2024-EEO-718' for an emergency order"),
    max_chars: z.number().int().min(MIN_MAX_CHARS).max(MAX_MAX_CHARS).optional().describe(`Most characters of text per answer (default ${DEFAULT_MAX_CHARS})`),
    offset: z.number().int().min(0).optional().describe("Characters to skip, for the next part of a long text (default 0)"),
  },
} satisfies Record<string, z.ZodRawShape>;

// The SDK's own zod-to-JSON-Schema step, with the options McpServer.registerTool uses, so the
// advertised schema is what registerTool would send. It is always z.object(shape).strict(),
// never the raw shape: registerTool's raw-shape form strips unknown keys (issue #22).
export function inputSchema(shape: z.ZodRawShape): ObjectJsonSchema {
  const { $schema: _drop, ...schema } = toJsonSchemaCompat(z.object(shape).strict(), {
    strictUnions: true,
    pipeStrategy: "input",
  }) as ObjectJsonSchema;
  return schema as ObjectJsonSchema;
}

// Every tool only reads. The five law-text tools answer from the bundled index, never a live
// API, so openWorldHint is false; the shared tools bring their own annotations (issue #38).
const LOCAL = { search_executive_orders: false, get_executive_order: false, search: false, get_section: false, list_titles: false, get_title: false, get_version: false };

export const TOOLS = annotateTools([
  {
    name: "search",
    title: "Search the law text",
    description: `Keyword search across the NYC Charter, Administrative Code, and Rules of the City of New York. Use it for what City law says: a rule, a deadline, how many days a review takes, land use (ULURP), community boards, housing, permits, fines. Short keyword queries work best (e.g. 'sidewalk shed', 'water tank inspection'), not full questions. An empty query is an error. A query or term of 3 or fewer letters and digits matches whole words only ('x' is not the x in 'wax'). The query is first matched as an exact phrase (quotes around the whole query are removed first); results are relevance-ranked, with heading matches above citation matches above body-text matches, and whole-word matches above substring matches. If the phrase matches nothing, question words and common words are dropped and sections containing the remaining terms are returned, ranked so rare words and words in a heading count most; the response's first line says when this happened and which terms were used. Each snippet is the text around the first match.`,
    inputSchema: inputSchema(SHAPES.search),
  },
  {
    name: "get_section",
    title: "Get a section",
    description: `Retrieve a specific section by its citation (e.g. '§ 259', 'Section 259', '11-602.1', 'Chapter 11'). Input is normalized (with or without '§', any case). Pass 'corpus' to disambiguate when the same citation exists in multiple documents (e.g. charter 'Chapter 3' vs a rules chapter); if multiple sections still match, a disambiguation list is returned. Each title of the Rules restarts its numbers, so name the title: '15 RCNY § 1-01' or 'Title 15 § 1-01' ('24 RCNY Health Code § 81.08'); a bare '§ 1-01' lists every title's, each labeled with its title. A citation may name its book ('NYC Charter § 1133', 'Admin. Code § 27-506'); then only that book is looked in. Code sections: 'FC 102', 'RS 18-1'. A code may be named in words ('Building Code 722.2.1.1.4'); a bare code number ('722.2.1.1.4') is looked for in every code. A part of a section ('§ 1133(b)(1)', 'Section FC 102.4(1)') returns the whole section; the first line names the part. Long text comes in parts, long lists in pages of 25; the answer gives the offset for the next.`,
    inputSchema: inputSchema(SHAPES.get_section),
  },
  {
    name: "list_titles",
    title: "List chapters or titles",
    description: `List a document's chapters in order, each with its heading. Administrative Code chapters show their section range, since several share a number: 'Chapter 1 (§ 3-101 to § 3-196)'. Rules chapters are listed by title, each title named before its chapters: 'Title 15, Chapter 18'; a chapter with no number, such as the Health Code, by its name: 'Title 24, New York City Health Code'.`,
    inputSchema: inputSchema(SHAPES.list_titles),
  },
  {
    name: "get_title",
    title: "Get a chapter or title",
    description: `List a chapter's sections in order: its heading, then each section's citation and heading (get_section gives the text). 'Chapter 70' gives every chapter with that number. Administrative Code and Rules: 'Title 24' gives every record in that title, chapter by chapter, including chapters with no number such as the Health Code ('Title 16' is not 16-A); 'Title 15, Chapter 18' gives only its Chapter 18. Any label list_titles gives works, such as 'Title 24, New York City Health Code' or 'Chapter 1 (§ 3-101 to § 3-196)'; a chapter name several titles share ('Appendix A') needs its title. Numbers match whole: 'Chapter 1' is not 'Chapter 10' or 'Chapter 1-A'.`,
    inputSchema: inputSchema(SHAPES.get_title),
  },
  {
    name: "get_version",
    title: "How current the text is",
    description: `Return the currency date for each document — how current the Charter, Administrative Code, and Rules are. Each corpus updates on its own schedule. Always call this tool before answering legal questions so responses are grounded in the correct version of the law.`,
    inputSchema: inputSchema(SHAPES.get_version),
  },
  {
    name: "search_executive_orders",
    title: "Search the mayor's executive orders",
    description: `Find New York City mayors' executive orders, from 1946 on, in City records BetaNYC collected: by words, mayor, year, number, and regular or emergency. The law search does not include them. Numbers restart with each mayor, so every order a number fits is listed with its mayor and year. Each has an ID for get_executive_order. Never say an order is in force because no revocation is shown.`,
    inputSchema: inputSchema(SHAPES.search_executive_orders),
  },
  {
    name: "get_executive_order",
    title: "Read an executive order",
    description: `The full text of one mayoral executive order by its ID, with its mayor, date, PDF, text quality, the orders it revoked or amended, the later orders that did the same to it, and whether it is known to be in effect.`,
    inputSchema: inputSchema(SHAPES.get_executive_order),
  },
  // What changed in this server, who built it, and where its data comes from (BetaNYC standard tools).
  ...betanyc.tools,
], LOCAL);

// Every failure: isError, a plain sentence, and the disclaimer like any other answer (issue
// #46). toolError (shared module 1.5.2) drops only real stack-frame lines ("    at f (x.js:1:2)")
// from the message, keeps every other line, and caps it at 1,000 characters. It does not shorten
// a value the caller sent: callers cut those with echo() first.
// An order tool's error carries the orders' disclaimer, not American Legal Publishing's.
function failed(message: string, tool = "") {
  const r = toolError(message);
  const text = r.content[0].text;
  return { ...r, content: [{ type: "text" as const, text: /_executive_orders?$/.test(tool) ? `${text}\n\n${ORDERS_COMPACT_FOOTER}` : withFooter(text) }] };
}

export async function callTool(name: string, args: unknown) {
  if (betanyc.handles(name)) {
    const out = betanyc.call(name, args);
    return { ...out, content: [{ type: "text" as const, text: `${out.content[0].text}\n\n${sharedToolFooter()}` }] };
  }
  try {
    switch (name) {
      case "search": {
        const { query, corpus, limit } = parseArgs("search", SHAPES.search, args);
        // Through 0.7.x an empty query matched every section (issue #95).
        if (isEmptyQuery(query)) {
          return failed(
            `search needs words to look for, and the query was empty${query ? " (only spaces or quote marks)" : ""}. ` +
              "Send a keyword or a phrase, such as 'sidewalk shed'. For a section you know by its citation, call get_section, such as get_section('§ 259')."
          );
        }
        const max = limit ?? 10;
        const { results, mode, terms, allTermResults, total, allTermTotal, patterns, wholeWords } = searchWithFallback(
          query,
          corpus ?? "all",
          max
        );
        // Short queries and terms match whole words only (issue #95): the answer says which.
        const whole =
          wholeWords.length === 0 ? null
          : mode === "phrase" ? `"${echo(wholeWords[0])}" has 3 or fewer letters and digits, so it matched whole words only, not inside longer words.`
          : wholeWords.length === 1 ? `The term "${echo(wholeWords[0])}" has 3 or fewer letters and digits, so it matched whole words only.`
          : `Terms of 3 or fewer letters and digits (${echo(wholeWords.join(", "))}) matched whole words only.`;
        if (results.length === 0) {
          const searched = corpus && corpus !== "all" ? [corpus] : ALL_CORPORA;
          return answer(`No results found for "${echo(query)}".${whole ? ` ${whole}` : ""} ${searchedLine(searched)}`, searched);
        }
        const notice = searchNotice(mode, terms, allTermTotal);
        const count = searchCountLine({ mode, shown: results.length, allTermResults, total, allTermTotal, limit: max });
        let cut = false;
        let linked = false;
        const body = results
          .map((s) => {
            cut ||= s.text.length > SNIPPET_CHARS;
            const url = siteUrl(s);
            linked ||= url !== null;
            return `[${s.corpus.toUpperCase()}] ${fullCitation(s)} — ${s.heading}${idTag(s)}\n${snippet(s.text, patterns)}${url ? `\n${url}` : ""}`;
          })
          .join("\n\n---\n\n");
        const cutNote = cut
          ? `Each snippet is at most ${SNIPPET_CHARS} characters of the section, around the first match; … marks text left out. get_section returns a section's full text.`
          : null;
        const linkNote = linked ? "Each law.beta.nyc link is that result's page on BetaNYC's unofficial copy." : null;
        // After the results, so the first line stays the notice (issue #30) and results start on line 3.
        const text = [notice, body, count, whole, cutNote, linkNote].filter(Boolean).join("\n\n");
        return answer(text, results.map((s) => s.corpus), "snippets");
      }

      case "get_section": {
        const { citation, corpus, max_chars, offset, id } = parseArgs("get_section", SHAPES.get_section, args);
        let result = getSection(citation, corpus);
        // `id` picks one of the citation's matches (issue #121): records that share a citation.
        let wrongId = false;
        if (id !== undefined && result.kind !== "none") {
          const all = result.kind === "match" ? [result.section] : result.candidates;
          const picked = all.find((s) => s.id === id.trim());
          if (picked) result = { kind: "match", section: picked, ...(result.subdivision ? { subdivision: result.subdivision } : {}) };
          else {
            wrongId = true;
            result = { kind: "ambiguous", candidates: all, ...(result.subdivision ? { subdivision: result.subdivision } : {}) };
          }
        }
        if (result.kind === "none") {
          if (result.rulesCitation && corpus) {
            // "RCNY" names the Rules (issue #59): it is not looked for in another document.
            return answer(
              `Section not found: "${echo(citation)}" is a citation of the Rules of the City of New York ("RCNY"), so it is not looked for in the ${SOURCES[corpus].title}. Ask again with corpus 'rules', or with no corpus.`,
              [corpus],
            );
          }
          if (result.bookCitation && corpus) {
            // "NYC Charter § 1133" names its book: it is not looked for in another.
            return answer(
              `Section not found: "${echo(citation)}" is a citation of the ${SOURCES[result.bookCitation].title}, so it is not looked for in the ${SOURCES[corpus].title}. Ask again with corpus '${result.bookCitation}', or with no corpus.`,
              [corpus],
            );
          }
          // A chapter's label (issue #121): get_title lists a chapter, get_section does not.
          const searched = corpus ? [corpus] : result.onlyIn ? [result.onlyIn] : ALL_CORPORA;
          const chapterIn = searched.filter((c) => {
            const t = findTitle(c, citation);
            return t.how === "chapters" && t.records.length > 0;
          });
          if (chapterIn.length) {
            const where = chapterIn.map((c) => `get_title with corpus '${c}' and title '${echo(citation)}'`).join(", or ");
            const books = chapterIn.map((c) => `the ${SOURCES[c].title}`).join(" and ");
            return answer(`"${echo(citation)}" is a chapter in ${books}, not a section. get_title lists its sections: ${where}.`, chapterIn);
          }
          if (result.onlyIn) {
            // The citation names its book (issue #121): say only it was searched, and which other
            // book has the section, when one does ("NYC Charter § 2-203" is in the Administrative Code).
            const book = SOURCES[result.onlyIn].title;
            const they = result.onlyIn === "rules" ? "only they were searched" : "only it was searched";
            const elsewhere: string[] = [];
            if (result.rest) {
              for (const other of ["charter", "admin_code"] as Corpus[]) {
                if (other === result.onlyIn) continue;
                const there = getSection(result.rest, other);
                if (there.kind === "match" && !there.subdivision) {
                  const name = other === "charter" ? "NYC Charter" : "NYC Administrative Code";
                  elsewhere.push(` The ${SOURCES[other].title} has ${echo(fullCitation(there.section))}: ask for '${name} ${echo(fullCitation(there.section))}'.`);
                }
              }
            }
            return answer(`Section not found: "${echo(citation)}". The citation names the ${book}, so ${they}.${elsewhere.join("")}`, [result.onlyIn]);
          }
          return answer(`Section not found: "${echo(citation)}". ${searchedLine(searched)}`, searched);
        }
        if (result.kind === "ambiguous") {
          // In pages of MAX_CANDIDATES, with `offset` (issue #95), worded as the other lists are.
          const { shown, note } = page(result.candidates, offset ?? 0, MAX_CANDIDATES);
          // Each candidate with its title (issue #59), so a person can tell the Rules' many
          // "§ 1-01" apart and ask again for the one they mean: "15 RCNY § 1-01".
          const list = shown
            .map((s) => {
              const name = titleName(s);
              return `[${s.corpus.toUpperCase()}] ${fullCitation(s)} — ${s.heading}${name ? ` (${name})` : ""}${idTag(s)}`;
            })
            .join("\n");
          // What to add to get one (issue #95): 'corpus' only when it was not given and the matches
          // are in more than one document; the title when the full citations name one.
          const corpora = [...new Set(result.candidates.map((s) => s.corpus))];
          const ways: string[] = [];
          if (!corpus && corpora.length > 1) ways.push(`set 'corpus' (${orList(corpora)})`);
          // Every match has the same full citation (issue #121): naming the title again gives this
          // list again, so the only way to one is its id.
          const keys = new Set(result.candidates.map((s) => `${s.corpus} ${fullCitation(s).toLowerCase()}`));
          const lead = wrongId
            ? `No section cited "${echo(citation)}" has id "${echo(id)}". The ones that do match are listed below${keys.size === 1 && result.candidates.length > 1 ? "; call again with 'id' set to the id on its line" : ""}.`
            : keys.size === 1
              ? `Multiple sections match "${echo(citation)}". They share that citation: to get one, call again with 'id' set to the id on its line.`
              : (() => {
                  const example = result.candidates.find((s) => fullCitation(s) !== s.citation);
                  ways.push(example
                    ? `name its title in the citation, as each line below does: '${fullCitation(example)}'`
                    : "use a more specific citation, or words from its heading");
                  if (result.candidates.some(sharesCitation)) ways.push("where lines share a citation, call again with 'id' set to the id on its line");
                  return `Multiple sections match "${echo(citation)}". To get one, ${ways.join(", or ")}.`;
                })();
          return answer(
            `${result.subdivision ? `You asked for ${echo(result.subdivision)}, a part of a section. The index holds whole sections, so these are the whole sections it may be in.\n\n` : ""}${lead}${list ? `\n\n${list}` : ""}${note ? `\n\n${note}` : ""}`,
            (shown.length ? shown : result.candidates).map((s) => s.corpus)
          );
        }
        const section = result.section;
        const name = titleName(section);
        // A part of a section (issue #76): the index has whole sections, so the first line says
        // which part was asked for and that the whole section follows.
        const part = result.subdivision
          ? `You asked for ${echo(result.subdivision)}, a part of ${fullCitation(section)}. The index holds whole sections, so the whole section follows.\n\n`
          : "";
        // The text in parts (issue #95): a line before it says which characters of how many, and
        // the offset for the next part. A text that fits whole has no such line, as before.
        const from = offset ?? 0;
        const { part: piece, end } = textPart(section.text, from, max_chars ?? DEFAULT_MAX_CHARS);
        const line = partLine(section.text.length, from, end);
        // The page for this record (issue #127), above the source line, which names the official text.
        const url = siteUrl(section);
        const link = url ? `\n\nLink to this ${section.level === "Chapter" ? "chapter" : "section"}: ${url} (BetaNYC's unofficial copy)` : "";
        const shownId = sharesCitation(section) ? `; id ${section.id}` : "";
        const text = `${part}[${section.corpus.toUpperCase()}] ${fullCitation(section)} (matched in corpus: ${section.corpus}${name ? `; in ${name}` : ""}${shownId})\n${section.heading}\n\n${line ? `${line}\n\n` : ""}${piece}${link}`;
        return answer(text, [section.corpus]);
      }

      case "list_titles": {
        const { corpus, limit, offset } = parseArgs("list_titles", SHAPES.list_titles, args);
        const titles = listTitles(corpus);
        if (titles.length === 0) {
          return answer(`No titles found for ${corpus}. ${searchedLine([corpus])}`, [corpus]);
        }
        const { shown, note } = page(titles, offset ?? 0, limit ?? 200);
        const byTitle = corpus === "rules" && titles.some((t) => t.titleHeading);
        const count = note ?? `${titles.length} chapters, in order${byTitle ? ", under their titles" : ""}.`;
        const lines = withTitleLines(corpus, shown.map((t) => ({ line: `${t.citation} — ${t.heading}`, title: t.title, titleHeading: t.titleHeading })));
        const text = [count, lines].join("\n\n");
        return answer(text, [corpus]);
      }

      case "get_title": {
        const { corpus, title, limit, offset } = parseArgs("get_title", SHAPES.get_title, args);
        const found = findTitle(corpus, title);
        // A chapter name several titles have (issue #121): ask which, rather than list every
        // record whose citation starts with it, from all over the document.
        if (found.sharedBy) {
          return answer(
            `Several titles of the ${SOURCES[corpus].title} have a chapter named "${echo(title)}": ${found.sharedBy.join("; ")}. Ask for one of them, such as '${found.sharedBy[0]}'. For an appendix inside a chapter, search for words from its heading.`,
            [corpus],
          );
        }
        let sections = found.records;
        let prefix = found.how === "prefix";
        // A bare number (issue #95): the Charter has chapters and no titles, so "11" is Chapter 11,
        // and the answer says so. Elsewhere it could be a title or a chapter: the answer asks.
        const bare = /^[A-Za-z]?\d[\dA-Za-z.-]*$/.test(title.trim()) ? title.trim() : null;
        let readAs: string | null = null;
        let bareHint = "";
        if (sections.length === 0 && bare) {
          if (corpus === "charter") {
            sections = getTitle(corpus, `Chapter ${bare}`);
            prefix = false;
            if (sections.length) readAs = `Read "${echo(bare)}" as "Chapter ${echo(bare)}": the Charter has chapters, not titles.`;
            else bareHint = ` The Charter has no Chapter ${echo(bare)}; list_titles lists its chapters.`;
          } else {
            bareHint = ` Ask for 'Title ${echo(bare)}' or 'Chapter ${echo(bare)}'.`;
          }
        }
        if (sections.length === 0) {
          const hint = bareHint ? bareHint : !namesTitle(title) || corpus === "admin_code"
            ? ""
            : corpus === "charter"
              ? " The Charter has no titles; ask for a chapter, which list_titles lists."
              : hasTitles(corpus)
                ? " list_titles lists each title's chapters."
                : " This copy of the index does not record Rules titles (it was built before 0.7.0); ask for a chapter, which list_titles lists.";
          return answer(`No sections found for "${echo(title)}" in ${corpus}.${hint} ${searchedLine([corpus])}`, [corpus]);
        }
        const { shown, note } = page(sections, offset ?? 0, limit ?? 200);
        const count = note ?? `${sections.length} records: each chapter's heading, then its sections in order.`;
        // Records matched by how their citation or heading starts are from anywhere in the document
        // (issue #121): each is named with its full citation and its own title, not listed under the
        // title of a chapter before it.
        const lines = prefix
          ? shown.map((s) => {
              const name = titleName(s);
              return `${fullCitation(s)} — ${s.heading}${name ? ` (${name})` : ""}${idTag(s)}`;
            }).join("\n")
          : withTitleLines(
              corpus,
              shown.map((s) => ({ line: `${s.citation} — ${s.heading}${idTag(s)}`, title: s.titleNumber ?? null, titleHeading: s.level === "Chapter" ? (s.titleHeading ?? null) : null })),
            );
        const text = [readAs, count, lines].filter(Boolean).join("\n\n");
        return answer(text, [corpus]);
      }

      case "get_version": {
        parseArgs("get_version", SHAPES.get_version, args);
        const versions = getVersions();
        const fmt = (label: string, v?: { currentThrough: string; indexedAt: string; sectionCount: number }) =>
          `${label} ${v?.currentThrough ?? "unknown"} (${v?.sectionCount ?? 0} sections; indexed ${v?.indexedAt ?? "unknown"})`;
        const lines = [
          fmt("NYC Charter:          ", versions.charter),
          fmt("Administrative Code:  ", versions.admin_code),
          fmt("Rules of NYC:         ", versions.rules),
        ];
        return answer(lines.join("\n"), ALL_CORPORA, "dates");
      }

      case "search_executive_orders": {
        const { query, limit, offset, ...filter } = parseArgs("search_executive_orders", SHAPES.search_executive_orders, args);
        const words = query !== undefined && !isEmptyQuery(query) ? query : null;
        if (words === null && Object.values(filter).every((v) => v === undefined)) {
          return failed("search_executive_orders needs something to look for: words in 'query', or a mayor, year, number or type.", name);
        }
        const from = offset ?? 0;
        const max = limit ?? 10;
        const found = words === null ? null : searchOrders(words, filter);
        const all = found ? found.results.map((e) => e.order) : listOrders(filter);
        const asked = [words && `"${echo(words)}"`, ...Object.entries(filter).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${echo(v)}`)].filter(Boolean).join(", ");
        if (all.length === 0) {
          return ordersAnswer(`No executive orders found for ${asked}. The archive may not have every order, so this does not mean there is none.`);
        }
        const shown = all.slice(from, from + max);
        const body = shown.map((o, i) => {
          const hit = found?.results[from + i];
          const { by } = orderLinks(o);
          const passage = !hit ? null
            : hit.sentence >= 0 ? `${hit.sentence ? "…" : ""}${snippet(hit.text.slice(hit.sentence), [])}`
            : snippet(hit.text, found!.patterns);
          return [orderLine(o), orderTitle(o), passage, inEffectLine(o, by).replace(/^(In effect: not known\.).*/, "$1"), `${o.text.trim() ? `Text quality: ${o.quality}` : "The archive has no text for this order"}. PDF: ${sourcePdf(o) ?? archivePdf(o) ?? "no link"}`].filter(Boolean).join("\n");
        }).join("\n\n---\n\n");
        const end = from + shown.length;
        const more = end < all.length ? ` Call again with offset ${end} for the next ones.` : "";
        // The word fallback (issue #30) counts every order with any one word: say how many have them all.
        const loose = found && found.mode !== "phrase"
          ? `No order has those exact words together. ${found.allTermTotal} ${found.allTermTotal === 1 ? "order has" : "orders have"} ${found.terms.length === 1 ? "this word" : "every one of these words"}: ${echo(found.terms.join(", "))}.${found.total > found.allTermTotal ? ` ${found.total - found.allTermTotal} more have only some.` : ""} ` +
            (found.terms.length > 1 ? "Orders with every word in one sentence come first. " : "") + "This matches words, not meaning, so read an order before you say what it did."
          : `${all.length === 1 ? "1 order matches" : `${all.length} orders match`} ${asked}.`;
        const count = shown.length === 0
          ? `Nothing at offset ${from}: there are ${all.length} in all. Call again with a smaller offset.`
          : `Showing ${from + 1} to ${end}, ${found ? "best match" : "newest"} first.${more}`;
        const several = filter.number !== undefined && all.length > 1
          ? "Numbers restart with each mayor, so more than one order has this number. Say which mayor and year you mean."
          : null;
        const points = pointNumbers(filter);
        const later = points.length
          ? `Also in the archive: ${points.length} with a number under this one, such as ${points[0].number}. They are separate, mostly later, orders. The newest is ${orderLine(points[0])}.`
          : null;
        const unknown = body.includes("In effect: not known.") ? '"Not known" does not mean an order is in force.' : null;
        return ordersAnswer([loose, count, several, later, body, unknown].filter(Boolean).join("\n\n"));
      }

      case "get_executive_order": {
        const { id, max_chars, offset } = parseArgs("get_executive_order", SHAPES.get_executive_order, args);
        const o = orderById(id);
        if (!o) {
          return ordersAnswer(
            `No executive order has the ID "${echo(id)}". An ID looks like 2026-EO-015, or 2024-EEO-718 for an emergency order. ` +
              "To find one by its number, mayor, year or words, call search_executive_orders. The archive may not have every order.",
          );
        }
        const from = offset ?? 0;
        const { part, end } = textPart(o.text, from, max_chars ?? DEFAULT_MAX_CHARS);
        const line = partLine(o.text.length, from, end);
        return ordersAnswer(
          [
            [orderLine(o), orderTitle(o), inEffectLine(o, orderLinks(o).by), qualityLine(o), pdfLines(o)].join("\n"),
            linkLines(o),
            line,
            o.text.trim() ? `Full text:\n\n${part}` : "Full text: none in the archive. Read the PDF.",
          ].filter(Boolean).join("\n\n"),
        );
      }

      default:
        return failed(`There is no tool named '${echo(name)}'. Available tools: ${TOOLS.map((t) => t.name).join(", ")}.`);
    }
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err), TOOLS.some((t) => t.name === name) ? name : "");
  }
}
