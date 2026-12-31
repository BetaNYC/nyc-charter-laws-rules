// Where each record's page is on law.beta.nyc (issue #127), from the index alone.
// test/site-data/site-links.test.js checks every real record against the site build.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sitePaths } from "../src/site-paths.js";

// Every real document has chapter records; `ch` is one, left out of what is compared.
const ch = { id: "ch", citation: "Chapter 99", level: "Chapter", titleNumber: "99" };
const paths = (corpus, records) => {
  const { ch: _chapter, ...rest } = Object.fromEntries(sitePaths(corpus, [ch, ...records]));
  return rest;
};

test("each document's path shape", () => {
  assert.deepEqual(paths("charter", [{ id: "a", citation: "Chapter 2-A", level: "Chapter" }, { id: "b", citation: "§ 20-t" }]), {
    a: "/charter/chapters/2-a", b: "/charter/sections/20-t",
  });
  assert.deepEqual(paths("admin_code", [
    { id: "a", citation: "Chapter 1", level: "Chapter", titleNumber: "16-A" },
    { id: "b", citation: "§ 16-501", titleNumber: "16-A" },
    { id: "c", citation: "2016", level: "Chapter" },
    { id: "d", citation: "L.L. 2016/002" },
  ]), {
    a: "/admin-code/titles/16-a/chapters/1", b: "/admin-code/sections/16-501",
    c: "/admin-code/titles/local-laws/chapters/2016", d: "/admin-code/sections/ll-2016-002",
  });
  assert.deepEqual(paths("rules", [{ id: "a", citation: "§ 1-01", titleNumber: "15" }, { id: "b", citation: "§ 1-01", titleNumber: "6" }]), {
    a: "/rules/titles/15/sections/1-01", b: "/rules/titles/6/sections/1-01",
  });
});

test("records that make one path each get American Legal's id", () => {
  assert.deepEqual(paths("charter", [{ id: "0-0-0-1", citation: "§ 808" }, { id: "0-0-0-2", citation: "§ 808" }]), {
    "0-0-0-1": "/charter/sections/808-0-0-0-1", "0-0-0-2": "/charter/sections/808-0-0-0-2",
  });
});

test("an index built before 0.7.0 (no levels) gives no paths: a chapter there looks like a section", () => {
  for (const corpus of ["charter", "admin_code", "rules"]) {
    assert.equal(sitePaths(corpus, [{ id: "a", citation: "Chapter 11" }, { id: "b", citation: "§ 259" }]).size, 0, corpus);
  }
});

test("a record whose title the index does not name has no path, never a guess", () => {
  assert.deepEqual(paths("rules", [{ id: "a", citation: "§ 1-01" }]), {});
  assert.deepEqual(paths("admin_code", [{ id: "a", citation: "Chapter 1", level: "Chapter" }]), {});
});

test("get_section and search on an index built before 0.7.0 give no link", () => {
  const dir = mkdtempSync(join(tmpdir(), "site-links-"));
  try {
    const records = [
      { corpus: "charter", id: "0-0-0-1", citation: "Chapter 11", heading: "Chapter 11: Independent Budget Office", text: "" },
      { corpus: "charter", id: "0-0-0-2", citation: "§ 259", heading: "§ 259 Independent budget office.", text: "There shall be an office." },
    ];
    const v = { currentThrough: "x", indexedAt: "2026-07-01T00:00:00.000Z", sectionCount: 2 };
    writeFileSync(join(dir, "charter.json"), JSON.stringify(records));
    writeFileSync(join(dir, "versions.json"), JSON.stringify({ charter: v, admin_code: v, rules: v }));
    const code = `const { callTool } = await import(${JSON.stringify(new URL("../dist/tools.js", import.meta.url).href)});
      const out = [];
      for (const [n, a] of [["get_section", { citation: "Chapter 11", corpus: "charter" }], ["get_section", { citation: "§ 259", corpus: "charter" }], ["search", { query: "budget office", corpus: "charter" }]]) out.push((await callTool(n, a)).content[0].text);
      console.log(JSON.stringify(out));`;
    const env = { ...process.env, NYC_LAWS_INDEX_DIR: dir };
    const answers = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" }));
    for (const a of answers) {
      assert.match(a, /Independent budget office/i);
      assert.doesNotMatch(a, /law\.beta\.nyc/);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
