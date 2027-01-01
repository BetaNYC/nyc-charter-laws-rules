// Every tool definition and the server instructions go to the model on every turn, so their
// size is a cost (issue #44). Text several tools share belongs once in the instructions.
//
// Measured 2026-11-18 at 16,966 characters (tools/list JSON plus instructions, shared module
// 1.5.0, with annotations); the budget is that plus about 6%. Raise it only on purpose, with
// a dated line here saying why.
// 2026-11-18, later the same day: list_titles and get_title gained limit and offset, and law
// answers a source line (#42, #40), then the disclaimer sentence repeated in five tool
// descriptions moved to the instructions alone (#48). Measured 16,711; budget unchanged.
// Review fixes (#49): shared module 1.5.1; tool descriptions unchanged (the citation hints
// were never moved out of get_section). Measured 16,711; budget unchanged.
// Round 2 of the #49 review: shared module 1.5.2, and the search description now says how
// the word fallback ranks. Measured 16,738; budget unchanged.
// Live check, 2026-11-19: list_titles and get_title now say how chapters are labeled and that
// get_title lists a chapter's sections (it returned only the chapter's heading). Measured 17,191;
// budget unchanged.
// 2026-11-24: get_section names the citations it now takes: a book's name ("NYC Charter §
// 1133"), code sections ("FC 102") and a part of a section ("§ 1133(b)(1)"). Measured 17,910;
// budget unchanged.
// 2026-11-26 (issue #95): search says short terms match whole words and an empty query is an
// error; get_section gains max_chars and offset (text in parts, lists in pages) and names the
// code forms it now takes ("Building Code 722.2.1.1.4", a bare "722.2.1.1.4"). Measured 18,624;
// budget raised to 19,000 on purpose, since the two parameters and what they do must be
// advertised for a client to page.
// 2026-12-30: search names everyday topics, so mcp.beta.nyc's find_tools, which matches words in
// names and descriptions, finds it (BetaNYC/mcp-server#136). Measured 19,368; budget unchanged.
// 2027-01-01 (issue #133): two tools for the mayor's executive orders, with their filters. Measured
// 21,598; budget raised to 21,800 on purpose.
//
// Requires: npm run build (dist/ must exist). Guaranteed by "pretest".

import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, SERVER_INSTRUCTIONS } from "../dist/tools.js";
import { toolListSize } from "../dist/betanyc-tools.js";

// Shared module 1.7.0 says how to get the short and the full answers (about 250 characters).
const BUDGET_CHARS = 21_800;

test("tool definitions plus server instructions stay within the size budget", () => {
  const size = toolListSize(TOOLS, SERVER_INSTRUCTIONS);
  assert.ok(size <= BUDGET_CHARS, `tools/list JSON + instructions is ${size} characters, over the ${BUDGET_CHARS} budget`);
});

// Issue #48: the disclaimer is said once, in the instructions, not in every description.
test("no sentence is repeated across the law-text tool descriptions", () => {
  const LAW = ["search_executive_orders", "get_executive_order", "search", "get_section", "list_titles", "get_title", "get_version"];
  const seen = new Map();
  for (const t of TOOLS.filter((x) => LAW.includes(x.name))) {
    for (const sentence of t.description.split(/(?<=\.)\s+/)) {
      if (sentence.length < 20) continue;
      assert.ok(!seen.has(sentence), `"${sentence}" is in both ${seen.get(sentence)} and ${t.name}; put it in the instructions once`);
      seen.set(sentence, t.name);
    }
    assert.doesNotMatch(t.description, /Not legal advice/, `${t.name}: the disclaimer belongs in the instructions and answers`);
  }
  assert.match(SERVER_INSTRUCTIONS, /does not constitute legal advice/);
});

// BetaNYC/mcp-server#136: find_tools scores whole words in a tool's name and description, and gave
// no law tool for this query.
test("search's description has the words people use for City rules and land use", () => {
  const { description } = TOOLS.find((t) => t.name === "search");
  for (const w of ["ULURP", "community board", "review", "days", "land use", "rule", "deadline"]) {
    assert.match(description, new RegExp(`\\b${w}s?\\b`), w);
  }
});
