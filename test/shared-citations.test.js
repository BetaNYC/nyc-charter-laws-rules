// Answers that could not be followed, or that said more than was done (issue #121):
//   - records that share one full citation ("Title 15, Appendices, § 1" is eleven sections of the
//     Water Board's rate schedule) are each fetched by `id`, which the lists give for them;
//   - a citation that names its book ("NYC Charter § 2-203") says only that book was searched,
//     and points to another book that has the section;
//   - get_title for a chapter name several titles share ("Appendix A") asks which title;
//   - get_section for a chapter label ("Chapter 1 (§ 3-101 to § 3-196)") points to get_title.
//
// Fixtures: a hand-made index written to a temporary directory (the publisher's shapes, not the
// publisher's text), served in a child process because the index directory is fixed at startup.
// One check runs on the committed index with loose bounds only, since the daily refresh runs this
// suite on new text.
//
// Requires: npm run build (dist/ must exist). Guaranteed by "pretest".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { callTool } from "../dist/tools.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const PRESENT = existsSync(join(ROOT, "data", "index", "json", "rules.json"));
const skip = !PRESENT && "corpus index not built";

const rec = (corpus, id, citation, heading, extra = {}) => ({ corpus, id, citation, heading, text: `${heading} text.`, ...extra });
const T15 = { titleNumber: "15" };

const INDEX = {
  charter: [
    rec("charter", "c-ch2", "Chapter 2", "Chapter 2: Council", { level: "Chapter" }),
    rec("charter", "c-28", "§ 28", "§ 28 Council meetings."),
    // The publisher's own repeat: two sections numbered 808.
    rec("charter", "c-808a", "§ 808", "Section 808. Evaluation and recommendations."),
    rec("charter", "c-808b", "§ 808", "Section 808. Public outreach and reporting."),
  ],
  admin_code: [
    rec("admin_code", "a-ch2", "Chapter 2", "Chapter 2: Council", { level: "Chapter", titleNumber: "2" }),
    rec("admin_code", "a-2-203", "§ 2-203", "§ 2-203 Council records.", { titleNumber: "2" }),
    rec("admin_code", "a-ch3", "Chapter 1", "Chapter 1: Comptroller", { level: "Chapter", titleNumber: "3" }),
    rec("admin_code", "a-3-101", "§ 3-101", "§ 3-101 Comptroller.", { titleNumber: "3" }),
    rec("admin_code", "a-3-196", "§ 3-196", "§ 3-196 Audits.", { titleNumber: "3" }),
  ],
  rules: [
    rec("rules", "r-t2-appa", "Appendix A", "Appendix A: Summary of Application Referral", { level: "Chapter", titleNumber: "2", titleHeading: "Title 2: Board of Standards and Appeals" }),
    rec("rules", "r-t15-app", "Appendices", "Appendices: New York City Water Board Rate Schedule and Regulations", { level: "Chapter", ...T15, titleHeading: "Title 15: Department of Environmental Protection" }),
    rec("rules", "r-t15-a", "Title 15, Appendices, Appendix A", "Appendix A: Water and Wastewater Rate Schedule", { level: "Subchapter", ...T15 }),
    rec("rules", "r-1a", "§ 1", "Section 1. Metered Water", T15),
    rec("rules", "r-2a", "§ 2", "Section 2. Unmetered Water", T15),
    rec("rules", "r-1b", "§ 1", "Section 1. General Provisions", T15),
    rec("rules", "r-1c", "§ 1", "Section 1. General Provisions", T15),
    rec("rules", "r-t28-ch54", "Chapter 54", "Chapter 54: Indoor Allergen Hazards", { level: "Chapter", titleNumber: "28", titleHeading: "Title 28: Housing Preservation and Development" }),
    rec("rules", "r-t28-appa", "Appendix A", "Appendix A: Lease/Commencement of Occupancy Notice", { titleNumber: "28" }),
    rec("rules", "r-t55-appa", "Appendix A", "Appendix A: Personnel Rules and Regulations", { level: "Chapter", titleNumber: "55", titleHeading: "Title 55: Department of Citywide Administrative Services" }),
  ],
};

function runServer(body) {
  const dir = mkdtempSync(join(tmpdir(), "shared-citations-index-"));
  try {
    for (const [corpus, list] of Object.entries(INDEX)) writeFileSync(join(dir, `${corpus}.json`), JSON.stringify(list));
    const v = (list) => ({ currentThrough: "test", indexedAt: "2026-12-23T00:00:00Z", sectionCount: list.length });
    writeFileSync(join(dir, "versions.json"), JSON.stringify(Object.fromEntries(Object.entries(INDEX).map(([k, l]) => [k, v(l)]))));
    const code = `const t = await import(${JSON.stringify(pathToFileURL(join(ROOT, "dist", "tools.js")).href)});
      const call = async (name, args) => { const r = await t.callTool(name, args); return { isError: Boolean(r.isError), text: r.content[0].text, body: r.content[0].text.split(/\\n\\n(?:Source: |BetaNYC modified this data: |---\\n⚠️|⚠️)/)[0] }; };
      const out = {};
      ${body}
      console.log(JSON.stringify(out));`;
    const env = { ...process.env, NYC_LAWS_INDEX_DIR: dir };
    delete env.NYC_CLR_FOOTER;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const out = runServer(`
  out["t15 §1"] = await call("get_section", { citation: "Title 15, Appendices, § 1" });
  for (const id of ["r-1a", "r-1b", "r-1c"]) out["t15 §1 " + id] = await call("get_section", { citation: "Title 15, Appendices, § 1", id });
  out["t15 §1 wrong id"] = await call("get_section", { citation: "Title 15, Appendices, § 1", id: "r-2a" });
  out["808"] = await call("get_section", { citation: "§ 808" });
  out["808 b"] = await call("get_section", { citation: "§ 808", id: "c-808b" });
  out["28 id"] = await call("get_section", { citation: "§ 28", id: "c-28" });
  out["28 wrong id"] = await call("get_section", { citation: "§ 28", id: "c-808a" });
  out["2-01 rules"] = await call("get_section", { citation: "§ 2", corpus: "rules" });
  out["search metered"] = await call("search", { query: "metered water" });
  out["title appendices"] = await call("get_title", { corpus: "rules", title: "Title 15, Appendices" });
  out["charter 2-203"] = await call("get_section", { citation: "NYC Charter § 2-203" });
  out["charter 999"] = await call("get_section", { citation: "NYC Charter § 999" });
  out["admin 28"] = await call("get_section", { citation: "Admin. Code § 28" });
  out["rcny 99"] = await call("get_section", { citation: "15 RCNY § 99-01" });
  out["building 999"] = await call("get_section", { citation: "Building Code 999" });
  out["plain 999"] = await call("get_section", { citation: "§ 999" });
  out["charter 28"] = await call("get_section", { citation: "NYC Charter § 28" });
  out["appendix a"] = await call("get_title", { corpus: "rules", title: "Appendix A" });
  out["t2 appendix a"] = await call("get_title", { corpus: "rules", title: "Title 2, Appendix A" });
  out["appendix b"] = await call("get_title", { corpus: "rules", title: "Appendix" });
  out["chapter label"] = await call("get_section", { citation: "Chapter 1 (§ 3-101 to § 3-196)", corpus: "admin_code" });
  out["chapter label all"] = await call("get_section", { citation: "Chapter 1 (§ 3-101 to § 3-196)" });
  out["title label"] = await call("get_section", { citation: "Title 2, Appendix A", corpus: "rules" });
`);

describe("records that share one citation are each fetched by id", () => {
  test("the list gives each one's id and says to call again with it, not to name a title they all share", () => {
    const b = out["t15 §1"].body;
    assert.match(b, /^Multiple sections match "Title 15, Appendices, § 1"\. They share that citation: to get one, call again with 'id' set to the id on its line\./);
    assert.doesNotMatch(b, /name its title in the citation/);
    for (const id of ["r-1a", "r-1b", "r-1c"]) assert.match(b, new RegExp(`^\\[RULES\\] Title 15, Appendices, § 1 — .* \\[id ${id}\\]$`, "m"), id);
  });
  test("each id gives its own section, the two with the same heading too", () => {
    assert.match(out["t15 §1 r-1a"].body, /^\[RULES\] Title 15, Appendices, § 1 \(matched in corpus: rules; in Title 15: Department of Environmental Protection; id r-1a\)\nSection 1\. Metered Water\n/);
    assert.match(out["t15 §1 r-1b"].body, /; id r-1b\)\nSection 1\. General Provisions\n/);
    assert.match(out["t15 §1 r-1c"].body, /; id r-1c\)\nSection 1\. General Provisions\n/);
  });
  test("an id that is not one of the citation's matches says so, and lists the matches", () => {
    const b = out["t15 §1 wrong id"].body;
    assert.match(b, /^No section cited "Title 15, Appendices, § 1" has id "r-2a"\. The ones that do match are listed below/);
    assert.match(b, /\[id r-1c\]$/m);
  });
  test("the Charter's two § 808 too", () => {
    assert.match(out["808"].body, /\[id c-808a\]$/m);
    assert.match(out["808 b"].body, /^\[CHARTER\] § 808 .*id c-808b\)\nSection 808\. Public outreach and reporting\./);
  });
  test("a citation with one match: the id agrees and changes nothing; a wrong one is refused", () => {
    assert.match(out["28 id"].body, /^\[CHARTER\] § 28 \(matched in corpus: charter\)\n§ 28 Council meetings\./);
    assert.match(out["28 wrong id"].body, /^No section cited "§ 28" has id "c-808a"\./);
  });
  test("lists whose citations differ give no ids, as before", () => {
    assert.doesNotMatch(out["2-01 rules"].body, /\[id /);
    assert.doesNotMatch(out["2-01 rules"].body, /'id'/);
  });
  test("search and get_title give the id of a record whose citation is shared", () => {
    assert.match(out["search metered"].body, /^\[RULES\] Title 15, Appendices, § 1 — Section 1\. Metered Water \[id r-1a\]$/m);
    assert.match(out["title appendices"].body, /^§ 1 — Section 1\. General Provisions \[id r-1b\]$/m);
    assert.match(out["title appendices"].body, /^§ 2 — Section 2\. Unmetered Water$/m, "a citation no other record has: no id");
  });
});

describe("a citation that names its book says only that book was searched", () => {
  test("NYC Charter § 2-203: the Charter only, and the Administrative Code has § 2-203", () => {
    const b = out["charter 2-203"].body;
    assert.match(b, /^Section not found: "NYC Charter § 2-203"\. The citation names the New York City Charter, so only it was searched\./);
    assert.doesNotMatch(b, /Administrative Code and the Rules/);
    assert.match(b, /The New York City Administrative Code has § 2-203: ask for 'NYC Administrative Code § 2-203'\./);
  });
  test("a section no book has: only the book named, and no pointer", () => {
    assert.match(out["charter 999"].body, /^Section not found: "NYC Charter § 999"\. The citation names the New York City Charter, so only it was searched\.$/m);
    assert.doesNotMatch(out["charter 999"].body, /has § 999/);
  });
  test("Admin. Code § 28 points to the Charter's § 28", () => {
    assert.match(out["admin 28"].body, /^Section not found: "Admin\. Code § 28"\. The citation names the New York City Administrative Code, so only it was searched\. The New York City Charter has § 28: ask for 'NYC Charter § 28'\./);
  });
  test("an RCNY citation searched only the Rules; a construction code only the Administrative Code", () => {
    assert.match(out["rcny 99"].body, /^Section not found: "15 RCNY § 99-01"\. The citation names the Rules of the City of New York, so only they were searched\./);
    assert.match(out["building 999"].body, /^Section not found: "Building Code 999"\. The citation names the New York City Administrative Code, so only it was searched\./);
  });
  test("a citation with no book still names all three; a found one is unchanged", () => {
    assert.match(out["plain 999"].body, /^Section not found: "§ 999"\. Searched: the New York City Charter, the New York City Administrative Code and the Rules of the City of New York\./);
    assert.match(out["charter 28"].body, /^\[CHARTER\] § 28 \(matched in corpus: charter\)/);
  });
});

describe("get_title: a chapter name several titles share asks which", () => {
  test("'Appendix A' names the titles that have it, and lists no mix of records", () => {
    const b = out["appendix a"].body;
    assert.match(b, /^Several titles of the Rules of the City of New York have a chapter named "Appendix A": Title 2, Appendix A; Title 55, Appendix A\. Ask for one of them, such as 'Title 2, Appendix A'\./);
    assert.doesNotMatch(b, /Lease\/Commencement/);
  });
  test("with its title, that chapter, as before", () => {
    assert.match(out["t2 appendix a"].body, /^1 records: each chapter's heading, then its sections in order\.\n\nTitle 2: Board of Standards and Appeals\nTitle 2, Appendix A — /);
  });
  test("records matched by how their citation starts are each named with their own title, not under another's", () => {
    const b = out["appendix b"].body;
    assert.match(b, /^Title 28, Appendix A — Appendix A: Lease\/Commencement of Occupancy Notice \(Title 28: Housing Preservation and Development\)$/m);
    assert.doesNotMatch(b, /^Title 15: Department of Environmental Protection$/m);
  });
});

describe("get_section given a chapter label points to get_title", () => {
  test("an Administrative Code chapter with its range", () => {
    assert.match(out["chapter label"].body, /^"Chapter 1 \(§ 3-101 to § 3-196\)" is a chapter in the New York City Administrative Code, not a section\. get_title lists its sections: get_title with corpus 'admin_code' and title 'Chapter 1 \(§ 3-101 to § 3-196\)'\./);
    assert.match(out["chapter label all"].body, /get_title with corpus 'admin_code' and title 'Chapter 1 \(§ 3-101 to § 3-196\)'/);
  });
  test("a chapter get_section finds by citation is still returned", () => {
    assert.match(out["title label"].body, /^\[RULES\] Title 2, Appendix A \(matched in corpus: rules/);
  });
});

describe("on the committed index", () => {
  test("every record of 'Title 15, Appendices, § 1' can be fetched by its id", { skip }, async () => {
    const list = (await callTool("get_section", { citation: "Title 15, Appendices, § 1", corpus: "rules" })).content[0].text;
    const ids = [...list.matchAll(/\[id ([^\]]+)\]$/gm)].map((m) => m[1]);
    assert.ok(ids.length >= 2, `${ids.length} ids`);
    const headings = new Set();
    for (const id of ids) {
      const t = (await callTool("get_section", { citation: "Title 15, Appendices, § 1", corpus: "rules", id })).content[0].text;
      assert.match(t, new RegExp(`id ${id}\\)\\n`), id);
      headings.add(t.split("\n")[1] + id);
    }
    assert.equal(headings.size, ids.length);
  });
});

describe("get_title takes an Administrative Code chapter's label with its title in front", () => {
  test("'Title 11, Chapter 6 (§ 11-601 to § 11-690)' is the same chapter as without the title", { skip }, async () => {
    const get = async (title) => (await callTool("get_title", { corpus: "admin_code", title, limit: 3 })).content[0].text;
    const plain = await get("Chapter 6 (§ 11-601 to § 11-690)");
    assert.doesNotMatch(plain, /No sections found/);
    assert.equal((await get("Title 11, Chapter 6 (§ 11-601 to § 11-690)")).split("\n\n")[0], plain.split("\n\n")[0]);
    assert.match(await get("Title 12, Chapter 6 (§ 11-601 to § 11-690)"), /No sections found/);
  });
});
