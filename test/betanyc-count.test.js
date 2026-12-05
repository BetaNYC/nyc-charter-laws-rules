// The visit counter, site/assets/betanyc-count.js: an unchanged copy of BetaNYC's shared snippet
// (canonical: BetaNYC/betanyc-ai-workspace, team/engineering/goatcounter/betanyc-count.js). Its
// own unit tests, adapted to this repo's runner, plus the browser path in a sandbox: what it sends
// on law.beta.nyc (no ?query, so no search text, and no #hash), and that it sends nothing on
// localhost or in a frame. That every built page loads it once is in site-build.test.js.
//
// This package is "type": "module", so require() would read the snippet as ESM, where `module`
// and `this` are undefined. It is a classic browser script; run it the way a browser would, in a
// fresh context (node:vm), with a stub `module` for the Node exports or a stub `window`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { COUNTER_ORIGIN, COUNTER_SCRIPT } from "../scripts/lib/site/config.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = join(ROOT, "site", "assets", "betanyc-count.js");
const SOURCE = readFileSync(FILE, "utf8");

function load() {
  const module = { exports: {} };
  vm.runInNewContext(SOURCE, { module, URL }, { filename: FILE });
  return module.exports;
}
const c = load();

test("path drops the query and the hash", () => {
  assert.equal(c.cleanPath("https://www.beta.nyc/boardstat/address.html?address=123+Main+St&geo=cd#x"), "www.beta.nyc/boardstat/address.html");
  assert.equal(c.cleanPath("https://betanyc.github.io/bikestat/#/?y=2025&zoom=13"), "betanyc.github.io/bikestat/");
  assert.equal(c.cleanPath("https://law.beta.nyc/search?q=rent+stabilization+123+Main+St&page=2"), "law.beta.nyc/search");
  assert.equal(c.cleanPath("not a url"), "");
});

test("referrer: other sites keep only their origin", () => {
  assert.equal(c.cleanReferrer("https://www.google.com/search?q=123+Main+St", "slam.beta.nyc"), "https://www.google.com/");
});

test("referrer: same site keeps host + path, no query", () => {
  assert.equal(c.cleanReferrer("https://slam.beta.nyc/map?addr=1+Centre+St", "slam.beta.nyc"), "slam.beta.nyc/map");
  assert.equal(c.cleanReferrer("https://law.beta.nyc/search?q=eviction", "law.beta.nyc"), "law.beta.nyc/search");
});

test("referrer: empty or odd schemes send nothing", () => {
  assert.equal(c.cleanReferrer("", "x"), "");
  assert.equal(c.cleanReferrer("android-app://com.google.android.gm/", "x"), "");
});

test("count URL encodes values and skips empty ones", () => {
  const u = c.countUrl({ p: "law.beta.nyc/charter/§ 259", t: "A & B", r: "", s: 390, b: 0, rnd: "abcde" });
  assert.equal(u, "https://betanyc.goatcounter.com/count?p=law.beta.nyc%2Fcharter%2F%C2%A7%20259&t=A%20%26%20B&s=390&b=0&rnd=abcde");
});

test("live hosts only", () => {
  for (const h of ["www.beta.nyc", "beta.nyc", "slam.beta.nyc", "law.beta.nyc", "boardstat.beta.nyc", "betanyc.github.io"]) assert.ok(c.LIVE.test(h), h);
  for (const h of ["localhost", "127.0.0.1", "notbeta.nyc", "beta.nyc.evil.com", "someone.github.io"]) assert.ok(!c.LIVE.test(h), h);
});

test("the site's endpoint is the counter's, and the copy keeps its header", () => {
  assert.equal(c.ENDPOINT, `${COUNTER_ORIGIN}/count`);
  assert.equal(COUNTER_SCRIPT, "/assets/betanyc-count.js");
  assert.match(SOURCE, /^\/\/ BetaNYC visit counter: GoatCounter/);
  assert.match(SOURCE, /Canonical copy: BetaNYC\/betanyc-ai-workspace, team\/engineering\/goatcounter\/betanyc-count\.js\./);
  assert.doesNotMatch(SOURCE, /gc\.zgo\.at/, "never GoatCounter's own count.js");
});

// A browser-shaped sandbox: what sendBeacon (or the <img> fallback) is asked to send.
function browse(href, { title = "Search | BetaNYC Law Reader", referrer = "", framed = false, beacon = true } = {}) {
  const sent = [];
  const appended = [];
  const loc = new URL(href);
  const doc = {
    title,
    referrer,
    readyState: "interactive",
    visibilityState: "visible",
    addEventListener() {},
    createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {} }),
    body: { appendChild: (el) => appended.push(el.src) },
  };
  const win = {
    location: { href: loc.href, hostname: loc.hostname },
    document: doc,
    screen: { width: 390 },
    navigator: beacon ? { webdriver: false, sendBeacon: (u) => (sent.push(u), true) } : { webdriver: false },
  };
  win.self = win;
  win.top = framed ? {} : win;
  vm.runInNewContext(SOURCE, { window: win, URL, Math }, { filename: FILE });
  return [...sent, ...appended];
}

test("on law.beta.nyc: one count, with no search text, query or hash", () => {
  const sent = browse("https://law.beta.nyc/search?q=123+Main+St+eviction&page=2#results", { referrer: "https://www.google.com/search?q=secret" });
  assert.equal(sent.length, 1);
  const u = new URL(sent[0]);
  assert.equal(u.origin + u.pathname, `${COUNTER_ORIGIN}/count`);
  assert.equal(u.searchParams.get("p"), "law.beta.nyc/search");
  assert.equal(u.searchParams.get("t"), "Search | BetaNYC Law Reader");
  assert.equal(u.searchParams.get("r"), "https://www.google.com/");
  assert.equal(u.searchParams.get("s"), "390");
  assert.deepEqual([...u.searchParams.keys()], ["p", "t", "r", "s", "b", "rnd"]);
  assert.doesNotMatch(sent[0], /Main|eviction|secret|results|page%3D|q%3D/i);
});

test("without sendBeacon it falls back to an <img>, with the same clean values", () => {
  const sent = browse("https://law.beta.nyc/charter/sections/259?x=1", { title: "NYC Charter § 259", beacon: false });
  assert.equal(sent.length, 1);
  assert.equal(new URL(sent[0]).searchParams.get("p"), "law.beta.nyc/charter/sections/259");
});

test("nothing is sent on localhost, 127.0.0.1, or inside a frame", () => {
  assert.deepEqual(browse("http://localhost:8080/search?q=x"), []);
  assert.deepEqual(browse("http://127.0.0.1:8080/"), []);
  assert.deepEqual(browse("https://law.beta.nyc/", { framed: true }), []);
});
