// The law.beta.nyc links the MCP server gives (issue #127), on the committed data: npm run
// test:site-data. For every record of all three books, siteUrl (dist/corpus.js, from the index
// alone) is the page the site build lays out for that record (loadBook, from the index and the
// structure). test/site-build.test.js checks that each laid-out page is written.
//
// Requires: npm run build. Guaranteed by "pretest:site-data".

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadBook } from "../../scripts/lib/site/model.js";
import { SITE_BASE } from "../../scripts/lib/site/config.js";
import { siteUrl } from "../../dist/corpus.js";

const read = (p) => readFileSync(new URL(`../../data/${p}`, import.meta.url), "utf8");

for (const corpus of ["charter", "admin_code", "rules"]) {
  test(`${corpus}: every record's link is the page the site builds for it`, () => {
    const book = loadBook({
      corpus,
      indexJsonText: read(`index/json/${corpus}.json`),
      structure: JSON.parse(read(`structure/${corpus}.json`)),
      versions: JSON.parse(read("index/json/versions.json")),
    });
    const wrong = [];
    for (const r of JSON.parse(read(`index/json/${corpus}.json`))) {
      const url = siteUrl(r);
      const want = SITE_BASE + book.byId.get(r.id).path;
      if (url !== want) wrong.push(`${r.id} ${r.citation}: ${url}, the site has ${want}`);
    }
    assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} links differ from the site's pages`);
  });
}
