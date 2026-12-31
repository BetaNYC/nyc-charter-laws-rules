// Where each record's page is on law.beta.nyc (issue #127), from the index alone.
// test/site-data/site-links.test.js checks every real record against the site build.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sitePaths } from "../src/site-paths.js";

const paths = (corpus, records) => Object.fromEntries(sitePaths(corpus, records));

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

test("a record whose title the index does not name has no path, never a guess", () => {
  assert.deepEqual(paths("rules", [{ id: "a", citation: "§ 1-01" }]), {});
  assert.deepEqual(paths("admin_code", [{ id: "a", citation: "Chapter 1", level: "Chapter" }]), {});
});
