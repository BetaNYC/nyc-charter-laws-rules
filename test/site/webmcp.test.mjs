// Exercise the native WebMCP API on the generated site, with only loopback requests.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { startServer } from "../../scripts/lib/site/serve.js";
import { buildThreeBookFixtureSite } from "./fixture-site.mjs";
import { closeBrowser, closeServer, HOOK_TIMEOUT } from "./cleanup.mjs";

let site, server, base, withTools, withoutTools;
const names = ["go_to_citation", "search"];
const missingWord = '"zxqvplknotarealterm"';

before(async () => {
  site = await buildThreeBookFixtureSite({ search: true });
  ({ server, url: base } = await startServer(site.outDir));
  [withTools, withoutTools] = await Promise.all([
    chromium.launch({ args: ["--enable-features=WebMCP"] }),
    chromium.launch({ args: ["--disable-features=WebMCP"] }),
  ]);
});

after(async () => {
  await Promise.all([closeBrowser(withTools), closeBrowser(withoutTools)]);
  closeServer(server);
  if (site) {
    rmSync(dirname(site.outDir), { recursive: true, force: true });
    rmSync(site.dataDirs.root, { recursive: true, force: true });
  }
}, { timeout: HOOK_TIMEOUT });

async function open(t, browser, path, configure) {
  const context = await browser.newContext();
  t.after(() => context.close(), { timeout: HOOK_TIMEOUT });
  await context.route("**/*", (route) => new URL(route.request().url()).origin === base
    ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await configure?.(page);
  await page.goto(base + path);
  return { page, errors };
}

async function waitForTools(page) {
  const deadline = Date.now() + 10_000;
  let actual;
  do {
    actual = await page.evaluate(async () =>
      (await document.modelContext?.getTools?.() ?? []).map((tool) => tool.name).sort());
    if (actual.length === names.length && names.every((name, index) => name === actual[index])) return;
    await delay(50);
  } while (Date.now() < deadline);
  assert.deepEqual(actual, names);
}

function callTool(page, name, args) {
  return page.evaluate(async ({ name, args }) => {
    const ctx = document.modelContext;
    const tool = (await ctx.getTools()).find((entry) => entry.name === name);
    const output = await ctx.executeTool(tool, args);
    return typeof output === "string" ? JSON.parse(output) : output;
  }, { name, args });
}

const searchStatus = (page) => page.locator("#search-status");
const resultPaths = (page) => page.locator("ol.hits .hit h2 a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
const charter = () => site.books.find((book) => book.corpus === "charter");
function uniqueSection() {
  const book = charter();
  const section = book.sections.find((entry) => /^§ \d+$/.test(entry.citation)
    && entry.structure.blocks.some((block) => block.anchor === "(a)")
    && !book.shared.some((entry2) => entry2.sections.includes(entry)));
  assert.ok(section, "fixture contains a unique citation and a subsection anchor");
  return section;
}

test("native search keeps Pagefind order and leaves the page, filters and history alone", async (t) => {
  const { page, errors } = await open(t, withTools, "/search?q=office");
  await waitForTools(page);
  await searchStatus(page).filter({ hasText: /Showing 1 to 10/ }).waitFor();
  const url = page.url();
  const history = await page.evaluate(() => window.history.length);
  const visible = await resultPaths(page);
  const status = await searchStatus(page).textContent();
  const unfiltered = await callTool(page, "search", { query: " office " });
  assert.equal(unfiltered.status, "ok");
  assert.equal(unfiltered.total, Number(/^\d+/.exec(status)[0]));
  assert.deepEqual(unfiltered.hits.map((hit) => hit.url), visible);
  assert.ok(unfiltered.hits.every((hit) =>
    hit.title && hit.citation && hit.book && hit.kind && /^\/(?:charter|admin-code|rules)\//.test(hit.url)));

  await page.goto(base + "/search?q=turnstile&kind=Section");
  await waitForTools(page);
  await searchStatus(page).filter({ hasText: /^1 result for “turnstile”/ }).waitFor();
  const filteredUrl = page.url();
  const filteredHistory = await page.evaluate(() => window.history.length);
  const filtered = await resultPaths(page);
  const tool = await callTool(page, "search", { query: "turnstile" });
  assert.equal(tool.status, "ok");
  assert.equal(tool.total, 2);
  assert.ok(tool.hits.some((hit) => hit.title === "L.L. 2016/002"));
  assert.deepEqual(await resultPaths(page), filtered);
  assert.equal(page.url(), filteredUrl);
  assert.equal(await page.evaluate(() => window.history.length), filteredHistory);
  assert.equal(await searchStatus(page).textContent(), "1 result for “turnstile”. Showing 1 to 1.");
  assert.deepEqual(await callTool(page, "search", { query: missingWord }), { status: "no_match", total: 0, hits: [] });
  assert.equal(page.url(), filteredUrl);
  await page.goBack();
  await searchStatus(page).filter({ hasText: /Showing 1 to 10/ }).waitFor();
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => window.history.length), history + 1);
  assert.deepEqual(await resultPaths(page), visible);
  assert.deepEqual(errors, []);
});

test("native citation lookup offers choices and keeps the subsection fragment on its way to the law", async (t) => {
  const { page, errors } = await open(t, withTools, "/");
  await waitForTools(page);
  const shared = charter().shared.find((entry) => entry.citation === "§ 530");
  const choices = await callTool(page, "go_to_citation", { citation: "530" });
  assert.equal(choices.status, "needs_choice");
  assert.equal(choices.total, 2);
  assert.deepEqual(choices.choices.map((entry) => entry.url).sort(), shared.sections.map((section) => section.path).sort());
  assert.ok(choices.choices.every((entry) => entry.citation === "NYC Charter § 530" && entry.book === "Charter" && entry.heading));
  assert.deepEqual(await callTool(page, "go_to_citation", { citation: "NYC Charter § 999999" }), { status: "no_match" });
  assert.equal(page.url(), base + "/");

  const section = uniqueSection();
  const destination = page.waitForURL((url) =>
    url.pathname === section.path && decodeURIComponent(url.hash) === "#(a)");
  // Dispatch from the page so the test observes navigation even if Chrome unloads the reply.
  await page.evaluate(async (citation) => {
    const ctx = document.modelContext;
    const tool = (await ctx.getTools()).find((entry) => entry.name === "go_to_citation");
    void ctx.executeTool(tool, { citation });
  }, "NYC Charter " + section.citation + "(a)");
  await destination;
  await page.waitForFunction(() => document.querySelector(":target")?.id === "(a)");
  await waitForTools(page);
  await page.goBack();
  assert.equal(page.url(), base + "/");
  await waitForTools(page);
  assert.deepEqual(errors, []);
});

test("invalid inputs avoid loading indexes, and missing index assets report unavailable", async (t) => {
  let requests = 0;
  const { page, errors } = await open(t, withTools, "/", async (page) => {
    await page.route(/\/(?:citations\.json|pagefind\/pagefind\.js)$/, (route) => {
      requests++;
      return route.fulfill({ status: 503, body: "unavailable" });
    });
  });
  await waitForTools(page);
  for (const args of [{ query: " " }, { query: "x".repeat(257) }, { query: "office", extra: true }, { query: 259 }]) {
    assert.deepEqual(await callTool(page, "search", args), { status: "invalid_input" });
  }
  assert.deepEqual(await callTool(page, "go_to_citation", { citation: " " }), { status: "invalid_input" });
  assert.equal(requests, 0);
  assert.deepEqual(await callTool(page, "search", { query: "office" }), { status: "unavailable" });
  assert.deepEqual(await callTool(page, "go_to_citation", { citation: "§ 259" }), { status: "unavailable" });
  assert.equal(requests, 2);
  assert.equal(page.url(), base + "/");
  assert.deepEqual(errors, []);
});

test("partial registration rolls back without removing an existing tool", async (t) => {
  const { page, errors } = await open(t, withTools, "/", (page) => page.addInitScript(() => {
    const context = document.modelContext;
    const register = context.registerTool.bind(context);
    context.registerTool = async (tool, options) => {
      if (tool.name === "search") {
        await register({
          name: "search",
          description: "Existing fixture tool",
          inputSchema: { type: "object" },
          execute: async () => ({ fixture: true }),
        });
        window.duplicateToolAttempted = true;
      }
      return register(tool, options);
    };
  }));
  // Polled from here, not with page.waitForFunction: that treats the promise an async predicate
  // returns as true at once, so under load the tools were read before the rollback had run.
  const deadline = Date.now() + 10_000;
  let state;
  do {
    state = await page.evaluate(async () => ({
      attempted: window.duplicateToolAttempted === true,
      names: (await document.modelContext.getTools()).map((tool) => tool.name),
    }));
    if (state.attempted && state.names.length === 1 && state.names[0] === "search") break;
    await delay(50);
  } while (Date.now() < deadline);
  assert.deepEqual(state, { attempted: true, names: ["search"] });
  assert.deepEqual(await callTool(page, "search", {}), { fixture: true });
  assert.deepEqual(errors, []);
});

test("invalid catalog destinations cannot navigate the current tab", async (t) => {
  const invalidPaths = ["//example.test/charter/sections/259", "/charter/../search", "/charter/sections/259?unexpected=1"];
  const records = invalidPaths.map((p, index) => {
    const number = String(94001 + index);
    return { p, k: [number], b: "Charter", c: "NYC Charter § " + number };
  });
  const { page, errors } = await open(t, withTools, "/", (page) =>
    page.route("**/citations.json", (route) => route.fulfill({ json: records })));
  await waitForTools(page);
  for (const { c } of records) {
    assert.deepEqual(await callTool(page, "go_to_citation", { citation: c }), { status: "unavailable" });
    assert.equal(page.url(), base + "/");
  }
  assert.deepEqual(errors, []);
});

test("canceling an invocation during citation loading prevents a late jump", async (t) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { page, errors } = await open(t, withTools, "/", (page) =>
    page.route("**/citations.json", async (route) => {
      await held;
      await route.continue();
    }));
  await waitForTools(page);
  const requested = page.waitForRequest("**/citations.json", { timeout: 10_000 });
  const result = page.evaluate(async (citation) => {
    const ctx = document.modelContext;
    const tool = (await ctx.getTools()).find((entry) => entry.name === "go_to_citation");
    const controller = new AbortController();
    window.abortTestInvocation = () => controller.abort();
    try {
      await ctx.executeTool(tool, { citation }, { signal: controller.signal });
      return null;
    } catch (error) {
      return error.name;
    }
  }, "NYC Charter " + uniqueSection().citation);
  try {
    // Wait for the index request by racing the call so a broken tool fails without hanging.
    assert.equal(await Promise.race([requested.then(() => "request"), result]), "request");
    await page.evaluate(() => window.abortTestInvocation());
    assert.equal(await result, "AbortError");
  } finally {
    release();
  }
  // This checks the reader can finish using the index once the canceled invocation is gone.
  assert.equal((await callTool(page, "go_to_citation", { citation: "530" })).status, "needs_choice");
  assert.equal(page.url(), base + "/");
  assert.deepEqual(errors, []);
});

test("human search and citation links work when WebMCP is absent or denied", async (t) => {
  for (const denied of [false, true]) {
    const { page, errors } = await open(t, denied ? withTools : withoutTools, "/", async (page) => {
      if (denied) {
        await page.route(base + "/", async (route) => {
          const pageResponse = await route.fetch();
          await route.fulfill({
            response: pageResponse,
            headers: { ...pageResponse.headers(), "Permissions-Policy": "tools=()" },
          });
        });
      }
    });
    if (denied) {
      assert.equal(await page.evaluate(() => document.featurePolicy.allowsFeature("tools")), false);
      assert.deepEqual(await page.evaluate(async () => {
        try {
          return (await document.modelContext.getTools()).map((tool) => tool.name);
        } catch (error) {
          if (error.name === "NotAllowedError") return [];
          throw error;
        }
      }), []);
    } else {
      assert.equal(await page.evaluate(() => typeof document.modelContext), "undefined");
      assert.equal(await page.evaluate(() =>
        performance.getEntriesByType("resource").some(({ name }) => /\/assets\/webmcp\.js$/.test(name))), false);
    }
    const box = page.getByRole("searchbox", { name: /Go to a section/ });
    await box.fill("turnstile");
    await Promise.all([page.waitForURL(base + "/search?q=turnstile"), box.press("Enter")]);
    await searchStatus(page).filter({ hasText: /^2 results for “turnstile”/ }).waitFor();
    assert.equal((await resultPaths(page)).length, 2);
    const section = uniqueSection();
    await box.fill(section.citation);
    await Promise.all([page.waitForURL(base + section.path), box.press("Enter")]);
    assert.equal((await page.locator("h1 .cite").textContent()).trim(), "NYC Charter " + section.citation);
    assert.deepEqual(errors, []);
  }
});
