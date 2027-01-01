#!/usr/bin/env node
// Copies the mayor's executive orders from BetaNYC's archive into the index (issue #133).
//
//   npm run fetch-orders                       main, from GitHub
//   npm run fetch-orders -- --repo DIR|URL --ref REF
//   npm run fetch-orders -- --accept-loss     take a copy with fewer orders, texts or links, once checked
//
// The archive, https://github.com/BetaNYC/nyc-executive-orders, publishes three files this reads:
// corpus/eo.json (1974 on), corpus/eo_pre1974.json and corpus/supersession.json. They are read at
// one commit, with git (a shallow clone with no PDFs), and written as one file,
// data/index/json/executive_orders.json, which ships in the npm package. Left out: the PDFs and
// `full_text_raw`, the archive's second copy of each text. The text itself is not changed.
//
// The file is rewritten only when an order or a link changed, so a day with nothing new makes no
// commit and no release. A copy that fails a check is refused and the old one stays.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ARCHIVE = "https://github.com/BetaNYC/nyc-executive-orders";
export const FILES = ["eo", "eo_pre1974", "supersession"];
/** A file with fewer than this share of the last copy's orders is refused: a broken build, not a correction. */
export const MIN_COUNT_RATIO = 0.95;

const ACCEPT = "Check the archive. If the loss is right, run npm run fetch-orders -- --accept-loss and commit the file";

const textOrNull = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

// The server reads the host with new URL() in every answer, so an address it cannot read must stop here.
function isWebLink(v) {
  try {
    return typeof v === "string" && !/\s/.test(v) && ["http:", "https:"].includes(new URL(v).protocol);
  } catch {
    return false;
  }
}

function order(r, file) {
  const bad = (why) => new Error(`${file}.json: ${r?.eo_id ?? "a record with no eo_id"}: ${why}`);
  if (!textOrNull(r?.eo_id)) throw bad("no eo_id");
  if (!Number.isInteger(r.year)) throw bad("year is not a whole number");
  if (!textOrNull(r.mayor)) throw bad("no mayor");
  if (typeof r.is_emergency !== "boolean") throw bad("is_emergency is not true or false");
  if (typeof r.full_text !== "string") throw bad("no full_text");
  if (!textOrNull(r.text_quality)) throw bad("no text_quality");
  if (![true, false, null].includes(r.in_effect)) throw bad("in_effect is not true, false or null");
  if (r.date_signed !== null && !/^\d{4}-\d{2}-\d{2}$/.test(r.date_signed)) throw bad("date_signed is not a date");
  if (r.source_pdf_url !== null && !isWebLink(r.source_pdf_url)) throw bad("source_pdf_url is not a web link");
  return {
    id: r.eo_id,
    number: textOrNull(r.number),
    year: r.year,
    emergency: r.is_emergency,
    signed: r.date_signed,
    mayor: r.mayor,
    title: textOrNull(r.title),
    pdf: r.source_pdf_url,
    pdfPath: textOrNull(r.pdf_path),
    inEffect: r.in_effect,
    quality: r.text_quality,
    textSource: textOrNull(r.text_source),
    text: r.full_text,
  };
}

/** The index file's contents, without `source`, from the archive's three parsed files. */
export function buildOrders({ eo, eo_pre1974, supersession }) {
  const counts = {};
  const orders = [];
  for (const [file, rows] of Object.entries({ eo, eo_pre1974 })) {
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${file}.json is not a list of orders`);
    counts[file] = rows.length;
    for (const r of rows) orders.push(order(r, file));
  }
  const ids = new Set(orders.map((o) => o.id));
  if (ids.size !== orders.length) throw new Error("two orders have the same eo_id");
  if (!Array.isArray(supersession?.edges)) throw new Error("supersession.json has no edges");
  // `matched` false: the archive read the words but did not match them to an order it holds.
  const links = [...supersession.edges.map((e) => [e, true]), ...(supersession.dangling_citations ?? []).map((e) => [e, false])]
    .map(([e, matched]) => {
      if (!ids.has(e.actor)) throw new Error(`supersession.json: ${e.actor} is not an order in the archive`);
      if (matched && !ids.has(e.target)) throw new Error(`supersession.json: ${e.target} is not an order in the archive`);
      if (!textOrNull(e.target) || !textOrNull(e.verb)) throw new Error(`supersession.json: ${e.actor} has a link with no order or verb`);
      return { from: e.actor, to: e.target, verb: e.verb, partial: e.partial === true, matched };
    });
  const newest = orders.map((o) => o.signed).filter(Boolean).sort().at(-1) ?? null;
  return { counts, newest, links, orders };
}

/** Throws when `next` has lost orders (past MIN_COUNT_RATIO), any order's text, or links the last copy had. */
export function checkNotShrunk(next, prior) {
  for (const [file, n] of Object.entries(prior?.counts ?? {})) {
    if ((next.counts[file] ?? 0) < n * MIN_COUNT_RATIO) {
      throw new Error(`${file}.json has ${next.counts[file] ?? 0} orders and the last copy had ${n}. ${ACCEPT}`);
    }
  }
  const had = new Set((prior?.orders ?? []).filter((o) => o.text.trim()).map((o) => o.id));
  const blank = (next.orders ?? []).filter((o) => !o.text.trim() && had.has(o.id)).map((o) => o.id);
  if (blank.length) throw new Error(`${blank.length} orders had text in the last copy and have none now: ${blank.slice(0, 5).join(", ")}. ${ACCEPT}`);
  const links = [prior?.links?.length ?? 0, next.links?.length ?? 0];
  if (links[1] < links[0]) throw new Error(`supersession.json has ${links[1]} links and the last copy had ${links[0]}. ${ACCEPT}`);
}

/** One order or link per line, so a day's change is a short diff. */
export function serialize({ source, counts, newest, links, orders }) {
  const list = (rows) => `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]`;
  return `{\n"source": ${JSON.stringify(source)},\n"counts": ${JSON.stringify(counts)},\n"newest": ${JSON.stringify(newest)},\n"links": ${list(links)},\n"orders": ${list(orders)}\n}\n`;
}

/**
 * Writes `outPath` from the archive at `ref`. Returns "updated" or "unchanged".
 * @param {{ repo?: string, ref?: string, outPath: string, acceptLoss?: boolean, now?: Date }} o
 */
export function fetchOrders({ repo = `${ARCHIVE}.git`, ref = "main", outPath, acceptLoss = false, now = new Date() }) {
  const dir = mkdtempSync(join(tmpdir(), "nyc-orders-"));
  try {
    const git = (...args) =>
      execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1024 ** 3, timeout: 300_000, stdio: ["ignore", "pipe", "pipe"] });
    git("init", "-q");
    // A partial fetch needs a named remote: the file contents are read from it when git show asks.
    git("remote", "add", "origin", repo);
    git("fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", ref);
    const [commit, committedAt] = git("log", "-1", "--format=%H %cI", "FETCH_HEAD").trim().split(" ");
    const parsed = Object.fromEntries(FILES.map((f) => [f, JSON.parse(git("show", `${commit}:corpus/${f}.json`))]));
    const next = buildOrders(parsed);
    const prior = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null;
    if (!acceptLoss) checkNotShrunk(next, prior);
    if (prior && JSON.stringify([prior.links, prior.orders]) === JSON.stringify([next.links, next.orders])) return "unchanged";
    const source = { repository: ARCHIVE, commit, committedAt, copiedAt: now.toISOString() };
    writeFileSync(`${outPath}.part`, serialize({ source, ...next }));
    renameSync(`${outPath}.part`, outPath);
    return "updated";
  } finally {
    rmSync(dir, { recursive: true, force: true }); // the temp clone made above
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const outPath = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "index", "json", "executive_orders.json");
  try {
    const what = fetchOrders({ repo: arg("--repo"), ref: arg("--ref"), acceptLoss: process.argv.includes("--accept-loss"), outPath });
    const { source, counts, newest } = JSON.parse(readFileSync(outPath, "utf8"));
    console.log(`fetch-orders: ${what}. ${counts.eo} orders from 1974 on and ${counts.eo_pre1974} before; newest ${newest}; archive commit ${source.commit}`);
  } catch (err) {
    console.error(`fetch-orders: the old copy stays: ${err.stderr?.trim() || err.message}`);
    process.exit(1);
  }
}
