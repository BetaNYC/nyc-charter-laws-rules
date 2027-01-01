// The mayor's executive orders (issue #133): the copy made from BetaNYC's archive, and the two tools.
// The daily refresh runs this suite on a new copy before it commits it, so nothing here depends on
// a count, on the newest date, or on the archive leaving `in_effect` empty.
//
// Requires: npm run build (dist/ must exist). Guaranteed by "pretest".

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { callTool, resetFooterState } from "../dist/tools.js";
import { opening, usefulTitle } from "../dist/orders.js";
import { buildOrders, checkNotShrunk, fetchOrders } from "../scripts/fetch-orders.js";
import { ordersMoves } from "../scripts/auto-release.js";

const ROOT = new URL("../", import.meta.url);
const data = JSON.parse(readFileSync(new URL("data/index/json/executive_orders.json", ROOT), "utf8"));
const text = async (tool, args) => {
  const r = await callTool(tool, args);
  assert.notEqual(r.isError, true, r.content[0].text);
  return r.content[0].text;
};
const find = (args) => text("search_executive_orders", args);
const get = (id, more = {}) => text("get_executive_order", { id, ...more });
const ids = (t) => [...t.matchAll(/^\[(\d{4}-[^\]]+)\] /gm)].map((m) => m[1]);

// ---------------------------------------------------------------- the committed copy

test("the copy holds as many orders as the archive's two files, each ID once", () => {
  assert.equal(data.orders.length, data.counts.eo + data.counts.eo_pre1974);
  assert.equal(data.orders.filter((o) => o.year < 1974).length, data.counts.eo_pre1974);
  assert.equal(new Set(data.orders.map((o) => o.id)).size, data.orders.length);
  assert.match(data.source.commit, /^[0-9a-f]{40}$/);
});

test("every answer says whose archive it is, the newest order's date, the copy's date, and that BetaNYC changed the data", async () => {
  for (const t of [await find({ year: 2026 }), await get("2026-EO-015"), await get("2026-EO-999"), await find({ query: "zzzzqq" })]) {
    assert.match(t, /The City's own executive orders, collected by BetaNYC from the City's Government Publications Portal \(https:\/\/a860-gpp\.nyc\.gov\)/);
    assert.ok(t.includes(`The newest order in this copy is dated ${data.newest}.`));
    assert.ok(t.includes(`The copy was made on ${data.source.copiedAt.slice(0, 10)}`));
    assert.match(t, /^BetaNYC modified this data: /m);
    assert.match(t, /not legal advice/i);
  }
});

// ---------------------------------------------------------------- numbers

test("a number that fits several mayors lists them all, with mayor and year", async () => {
  const t = await find({ number: "15", type: "regular", limit: 50 });
  const want = data.orders.filter((o) => !o.emergency && o.number?.replace(/^0+/, "") === "15");
  assert.deepEqual(ids(t).sort(), want.map((o) => o.id).sort());
  for (const m of ["Mamdani", "Adams", "de Blasio", "Bloomberg", "Koch", "Beame", "Lindsay"]) assert.match(t, new RegExp(`Executive Order 15 of \\d{4}, Mayor ${m}`));
  assert.match(t, /Numbers restart with each mayor/);
});

test("the archive's leading zeros do not matter: 8, 08, 'No. 8' and the ID 2026-eo-8", async () => {
  for (const number of ["8", "08", "No. 8", "Executive Order 8"]) {
    assert.deepEqual(ids(await find({ number, mayor: "Mayor Zohran Mamdani", type: "regular" })), ["2026-EO-008"], number);
  }
  assert.match(await get(" 2026-eo-8 "), /^\[2026-EO-008\]/);
});

test("emergency orders: the filter, and 1.1, 1.2 … are not number 1 but are pointed to", async () => {
  const t = await find({ number: "1", mayor: "Mamdani", type: "emergency" });
  assert.deepEqual(ids(t), ["2026-EEO-1"]);
  assert.match(t, /Also in the archive: \d+ with a number under this one/);
  assert.deepEqual(ids(await find({ number: "1.10", mayor: "Mamdani" })), ["2026-EEO-1.10"]);
  for (const id of ids(await find({ type: "emergency", year: 2024, limit: 50 }))) assert.match(id, /^2024-EEO-/);
  for (const id of ids(await find({ type: "regular", year: 2024, limit: 50 }))) assert.match(id, /^2024-EO-/);
});

test("pages cover every match once", async () => {
  const want = data.orders.filter((o) => o.mayor === "Dinkins").length;
  const seen = [];
  for (let offset = 0; offset < want; offset += 50) seen.push(...ids(await find({ mayor: "dinkins", limit: 50, offset })));
  assert.equal(new Set(seen).size, want);
  assert.match(await find({ mayor: "dinkins", offset: 9999 }), /Nothing at offset 9999/);
});

// ---------------------------------------------------------------- in effect, and links

test("a revoked order: not called in force, and the order that revoked it is named", async () => {
  const t = await get("2013-EO-306");
  assert.match(t, /^In effect: .*the archive lists this order as revoked by Executive Order 3 of 2022, Mayor Adams.* A later order can keep some parts, so read 2022-EO-003 /m);
  assert.match(t, /^- revoked: Executive Order 3 of 2022, Mayor Adams, signed 2022-01-19 \[2022-EO-003\]$/m);
  assert.match(await get("2022-EO-003"), /Orders the archive lists this one as changing:\n(?:- .*\n)*- revoked: Executive Order 306 of 2013/);
});

test("an order with an empty in_effect is never called in force", async () => {
  const linkedTo = new Set(data.links.map((l) => l.to));
  for (const emergency of [false, true]) {
    const o = data.orders.find((x) => x.inEffect === null && x.emergency === emergency && !linkedTo.has(x.id) && x.year >= 1974);
    const t = await get(o.id);
    assert.match(t, /^In effect: not known\. /m, o.id);
    assert.match(t, emergency ? /Do not say it is in force/ : /That does not mean it is still in force/);
    assert.doesNotMatch(t, /^In effect: yes/m);
  }
  assert.match(await find({ mayor: "Koch", limit: 50 }), /"Not known" does not mean an order is in force/);
});

test("orders that Executive Order 1 of 2026 revoked without naming them say so; emergency and earlier ones do not", async () => {
  const sweep = data.orders.find((o) => o.id === "2026-EO-001");
  assert.match(sweep.text, /All Executive Orders issued on or after September 26, 2024,\s+and in effect on\s+December 3 ?[1I], 2025, are hereby revoked/);
  assert.match(await get("2025-EO-051"), /^In effect: .*Executive Order 1 of 2026.* says it revokes /m);
  const earlier = data.orders.find((o) => o.year === 2024 && !o.emergency && o.signed < "2024-09-26");
  const emergency = data.orders.find((o) => o.year === 2025 && o.emergency);
  for (const o of [earlier, emergency]) assert.doesNotMatch(await get(o.id), /Executive Order 1 of 2026/, o.id);
});

test("a revocation the archive lists is never called complete: every one points to the later order", async () => {
  const revoked = data.links.filter((l) => l.matched && !l.partial && l.verb !== "amended");
  assert.ok(revoked.length > 50);
  for (const l of revoked) {
    const t = await get(l.to, { max_chars: 1000 });
    const line = /^In effect: .*$/m.exec(t)[0];
    assert.match(line, /the archive lists this order as /, l.to);
    assert.match(line, /A later order can keep some parts, so read /, l.to);
    assert.ok(line.includes(l.from), `${l.to} names ${l.from}`);
  }
  const list = await find({ number: "306", mayor: "Bloomberg", year: 2013, type: "regular" });
  assert.match(list, /A later order can keep some parts, so read 2022-EO-003 /, "search says it too");
  // Order 49 of 2025 keeps sections 13 and 15 of Order 46, so the archive lists it as revoked in part.
  assert.match(await get("2025-EO-046"), /^- revoked in part: Executive Order 49 of 2025/m);
  // No answer says in its own words that an order ended.
  for (const o of data.orders.filter((_, i) => i % 40 === 0)) {
    const t = await get(o.id, { max_chars: 1000 });
    assert.doesNotMatch(t.slice(0, t.indexOf("Full text:")).replace(/It opens: .*/, ""), /\bended\b/, o.id);
  }
});

// ---------------------------------------------------------------- old orders, poor scans, PDFs

test("a pre-1974 order with a poor scan: needs-review, read from a scan, a bound volume, and links marked not confirmed", async () => {
  const t = await get("1968-EO-071");
  const o = data.orders.find((x) => x.id === "1968-EO-071");
  assert.match(t, /Mayor Lindsay, signed 1968-04-02/);
  assert.ok(t.includes(`Text read from a scan by software. The archive's quality label: ${o.quality}`));
  assert.match(t, /Check the PDF before you quote it/);
  assert.match(t, /^Source PDF: https:\/\/a860-gpp\.nyc\.gov\/\S+ \(a bound volume/m);
  assert.match(t, /Executive Order 2 of 1974, Mayor Beame/);
  const poor = data.orders.find((x) => x.quality === "needs-review");
  assert.match(await get(poor.id), /quality label: needs-review \(the text may have errors or missing pages\)/);
});

test("no number, no date, or no public PDF link: the answer says so", async () => {
  const unnumbered = data.orders.find((o) => o.number === null);
  assert.match(await get(unnumbered.id), /with no number of \d{4}/);
  const undated = data.orders.find((o) => o.signed === null);
  assert.match(await get(undated.id), /signing date not known, filed under \d{4}/);
  // The City's inside-only address (.nycnet) does not open for the public, so it is not given.
  for (const o of data.orders.filter((x) => x.pdf === null || /\.nycnet\//.test(x.pdf))) {
    const t = await get(o.id);
    assert.match(t, /Source PDF: the archive has no public link/, o.id);
    assert.match(t, /BetaNYC's copy of the PDF: https:\/\/github\.com\/BetaNYC\/nyc-executive-orders\/blob\/[0-9a-f]{40}\//, o.id);
    assert.doesNotMatch(t, /nycnet/, o.id);
  }
});

test("a title that is only letterhead or a number gives the order's first words instead", () => {
  for (const t of [null, "CITY OF NEw YORK OFFICE OF THE MAYOR", "T H E C I T Y O F N E W Y O R K O F F I C E O F T H E M A Y O R", "Executive Order No. 15", "Emergency Executive Order No. 1.37", "MAYOR"]) assert.equal(usefulTitle(t), false, t);
  for (const t of ["MENTAL HEALTH COUNCIL", "DEPUTY MAYORS", "MAYOR'S OFFICE OF DATA ANALYTICS"]) assert.equal(usefulTitle(t), true, t);
  assert.match(opening(data.orders.find((o) => o.id === "2026-EO-015")), /^ESTABLISHING THE OFFICE OF COMMUNITY SAFETY/);
});

test("a long order comes in parts that join back into the whole text", async () => {
  const o = data.orders.find((x) => x.id === "2026-EO-002");
  let got = "";
  for (let offset = 0; offset !== null; ) {
    const t = await get(o.id, { max_chars: 20_000, offset });
    got += t.slice(t.indexOf("Full text:\n\n") + 12, t.lastIndexOf("\n\nThe City's own executive orders"));
    offset = /Call again with offset (\d+) for the next part/.exec(t)?.[1] ?? null;
    if (offset !== null) offset = Number(offset);
  }
  assert.equal(got, o.text);
});

// ---------------------------------------------------------------- words

test("'Which orders created a Mayor's Office?' finds orders that say 'established'", async () => {
  const t = await find({ query: "Which orders created a Mayor’s Office?" });
  for (const id of ["2019-EO-039", "1973-EO-081", "2021-EO-068"]) assert.ok(ids(t).includes(id), id);
  assert.match(t, /This matches words, not meaning/);
});

test("a question with small words is searched by its real words, and the answer says how it matched", async () => {
  const t = await find({ query: "executive order on housing" });
  const housing = data.orders.filter((o) => /(?<![\p{L}\p{N}])housing/iu.test(`${o.title ?? ""} ${o.text}`)).length;
  assert.ok(housing > 100);
  assert.match(t, new RegExp(`^No order has those exact words together\\. ${housing} orders have this word: housing\\.`));
  assert.match(t, new RegExp(`offset 10 for the next`));
});

test("number takes '15 of 2026' and an ID, and finds that one order", async () => {
  for (const number of ["15 of 2026", "Executive Order 15 of 2026", "No. 15 (2026)", "2026-EO-015", "2026-eo-15"]) {
    assert.deepEqual(ids(await find({ number, type: "regular" })), ["2026-EO-015"], number);
  }
  assert.deepEqual(ids(await find({ number: "2026-EEO-1.10" })), ["2026-EEO-1.10"]);
});

test("American Legal Publishing's note is on no order answer, in either footer mode, errors included", async () => {
  try {
    for (const mode of ["full", "full-then-compact"]) {
      resetFooterState({ NYC_CLR_FOOTER: mode });
      for (const [tool, args] of [["search_executive_orders", { year: 2026 }], ["search_executive_orders", {}], ["search_executive_orders", { mayor: "Trump" }], ["get_executive_order", { id: "2026-EO-015", max_chars: 1000 }], ["get_executive_order", {}]]) {
        const t = (await callTool(tool, args)).content[0].text;
        assert.doesNotMatch(t, /amlegal|American Legal/i, `${mode} ${tool}`);
        assert.match(t, /Not legal advice/);
      }
    }
  } finally {
    resetFooterState();
  }
});

test("bad requests say what to fix, and the law search never returns an order", async () => {
  for (const [args, want] of [[{}, /needs something to look for/], [{ mayor: "Trump" }, /No mayor by that name.*Mamdani/], [{ number: "abc" }, /'number' must be/], [{ bogus: 1 }, /does not accept 'bogus'/]]) {
    const r = await callTool("search_executive_orders", args);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, want);
  }
  assert.match(await get("EO 15"), /An ID looks like 2026-EO-015/);
  for (const query of ["Executive Order 15", "Office of Community Safety"]) {
    const t = await text("search", { query, limit: 50 });
    assert.doesNotMatch(t, /^\[\d{4}-E?EO-/m);
    assert.doesNotMatch(t, /The City's own executive orders/);
  }
});

test("no executive_orders.json (an older NYC_LAWS_INDEX_DIR): the order tools say so, and the rest works", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-orders-"));
  try {
    writeFileSync(join(dir, "versions.json"), readFileSync(new URL("data/index/json/versions.json", ROOT)));
    const code = `const { callTool } = await import(${JSON.stringify(new URL("dist/tools.js", ROOT).href)});
      console.log(JSON.stringify([await callTool("search_executive_orders", { year: 2026 }), await callTool("get_version", {})]));`;
    const [orders, version] = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, NYC_LAWS_INDEX_DIR: dir }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    assert.equal(orders.isError, true);
    assert.match(orders.content[0].text, /index for the mayor's executive orders is missing/);
    assert.notEqual(version.isError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- making the copy (a small local archive; no network)

const record = (eo_id, more = {}) => ({
  eo_id, number: "001", year: 2030, is_emergency: false, date_signed: "2030-01-02", mayor: "Example", title: null,
  source_pdf_url: "https://example.org/a.pdf", pdf_path: "pdfs/a.pdf", in_effect: null, text_source: "born-digital",
  text_quality: "clean", full_text: "EXECUTIVE ORDER NO. 1", full_text_raw: "RAW", a_new_field: 1, ...more,
});
const archive = (eo) => ({
  eo,
  eo_pre1974: [record("1950-EO-001", { year: 1950, date_signed: null })],
  supersession: { edges: [{ actor: "2030-EO-001", target: "1950-EO-001", verb: "revoked", partial: false }], dangling_citations: [{ actor: "2030-EO-001", target: "EO-9", verb: "amended" }] },
});

test("fetch-orders: a newer archive is taken with no code change; the same one again changes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "fetch-orders-"));
  try {
    const repo = join(dir, "archive");
    const outPath = join(dir, "orders.json");
    mkdirSync(join(repo, "corpus"), { recursive: true });
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.org", ...a], { env, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    const commit = (files) => {
      for (const [f, v] of Object.entries(files)) writeFileSync(join(repo, "corpus", `${f}.json`), JSON.stringify(v));
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "x");
      return git("rev-parse", "HEAD").trim();
    };
    const fetch = (now) => fetchOrders({ repo: pathToFileURL(repo).href, outPath, now: new Date(now) });
    const read = () => JSON.parse(readFileSync(outPath, "utf8"));

    const first = commit(archive([record("2030-EO-001")]));
    assert.equal(fetch("2030-02-01"), "updated");
    assert.equal(read().source.commit, first);
    assert.deepEqual(read().counts, { eo: 1, eo_pre1974: 1 });
    assert.equal("full_text_raw" in read().orders[0], false);
    assert.doesNotMatch(readFileSync(outPath, "utf8"), /RAW/);
    assert.deepEqual(read().links.map((l) => l.matched), [true, false]);

    const before = readFileSync(outPath, "utf8");
    commit({});
    assert.equal(fetch("2030-02-02"), "unchanged");
    assert.equal(readFileSync(outPath, "utf8"), before, "a commit that changes no order rewrites nothing");

    commit(archive([record("2030-EO-001", { in_effect: false }), record("2030-EEO-1", { is_emergency: true, date_signed: "2030-02-02" })]));
    assert.equal(fetch("2030-02-03"), "updated");
    assert.equal(read().newest, "2030-02-02");
    assert.equal(read().orders[0].inEffect, false);

    const good = readFileSync(outPath, "utf8");
    commit({ eo: [] });
    assert.throws(() => fetch("2030-02-04"), /not a list of orders/);
    assert.equal(readFileSync(outPath, "utf8"), good, "a refused copy leaves the old one");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fetch-orders refuses an order that lost its text, and fewer links; one that never had text stays", () => {
  const copy = (texts, links = 2) => ({ counts: { eo: 2 }, orders: texts.map((text, i) => ({ id: `2008-EO-00${i}`, text })), links: Array(links).fill({}) });
  assert.throws(() => checkNotShrunk(copy(["words", " \n"]), copy(["words", "words"])), /1 orders had text in the last copy and have none now: 2008-EO-001\..*--accept-loss/);
  assert.throws(() => checkNotShrunk(copy(["words", "words"], 1), copy(["words", "words"])), /has 1 links and the last copy had 2/);
  checkNotShrunk(copy(["words", ""]), copy(["words", ""]));
  checkNotShrunk(copy(["", "words"], 3), null);
  // The real copy with every 2008 text blanked, as the review did.
  const blanked = { ...data, orders: data.orders.map((o) => (o.year === 2008 ? { ...o, text: "" } : o)) };
  assert.throws(() => checkNotShrunk(blanked, data), /orders had text in the last copy/);
});

test("an order with no text in the archive says so", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-text-"));
  try {
    writeFileSync(join(dir, "versions.json"), "{}");
    const copy = { ...data, links: [], orders: [{ ...data.orders.find((o) => o.id === "2026-EO-015"), text: "", quality: "clean" }] };
    writeFileSync(join(dir, "executive_orders.json"), JSON.stringify(copy));
    const code = `const { callTool } = await import(${JSON.stringify(new URL("dist/tools.js", ROOT).href)});
      console.log(JSON.stringify([await callTool("get_executive_order", { id: "2026-EO-015" }), await callTool("search_executive_orders", { year: 2026 })]));`;
    const [one, list] = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, NYC_LAWS_INDEX_DIR: dir }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    assert.match(one.content[0].text, /The archive has no text for this order\. Read the PDF\./);
    assert.match(one.content[0].text, /Full text: none in the archive/);
    assert.doesNotMatch(one.content[0].text, /quality label/);
    assert.match(list.content[0].text, /The archive has no text for this order\. PDF: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fetch-orders refuses a broken or shrunken archive", () => {
  const build = (r) => () => buildOrders(archive([r]));
  assert.throws(build(record("2030-EO-001", { mayor: "" })), /no mayor/);
  assert.throws(build(record("2030-EO-001", { in_effect: "maybe" })), /in_effect/);
  assert.throws(build(record("2030-EO-001", { source_pdf_url: "javascript:alert(1)" })), /not a web link/);
  for (const bad of ["https://[bad", "http://", "https://exa mple.org/a.pdf"]) assert.throws(build(record("2030-EO-001", { source_pdf_url: bad })), /not a web link/, bad);
  assert.throws(build(record("2030-EO-002")), /2030-EO-001 is not an order/);
  assert.throws(() => buildOrders(archive([record("2030-EO-001"), record("2030-EO-001")])), /same eo_id/);
  assert.throws(() => checkNotShrunk({ counts: { eo: 94 } }, { counts: { eo: 100 } }), /has 94 orders and the last copy had 100/);
  checkNotShrunk({ counts: { eo: 95 } }, { counts: { eo: 100 } });
});

test("an automatic release names a changed copy of the orders", () => {
  const copy = (copiedAt, n, newest) => ({ source: { copiedAt }, newest, orders: Array(n).fill({}) });
  assert.deepEqual(ordersMoves(copy("a", 1, "2026-07-14"), copy("a", 1, "2026-07-14")), []);
  assert.deepEqual(ordersMoves(copy("a", 1, "2026-07-14"), copy("b", 2, "2026-07-20")), ["Executive orders 1, newest 2026-07-14 -> 2, newest 2026-07-20"]);
});
