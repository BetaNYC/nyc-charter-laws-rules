import { jumpTarget, lookup, pageUrl } from "./jump.js";
import { PAGE_SIZE, readPagefindPage, searchPagefind } from "./pagefind.js";

const MAX_INPUT_LENGTH = 256;
const READER_PATH = /^\/(?:charter|admin-code|rules)\//;

function inputSchema(field) {
  return {
    type: "object",
    properties: { [field]: { type: "string", minLength: 1, maxLength: MAX_INPUT_LENGTH } },
    required: [field],
    additionalProperties: false,
  };
}

function readInput(input, field) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).length !== 1 || !Object.hasOwn(input, field)) return "";
  const value = input[field];
  return typeof value === "string" && value.length <= MAX_INPUT_LENGTH ? value.trim() : "";
}

function toolExecution(field, run) {
  return async (input, { signal } = {}) => {
    signal?.throwIfAborted();
    const value = readInput(input, field);
    if (!value) return { status: "invalid_input" };
    try {
      return await run(value, signal);
    } catch {
      signal?.throwIfAborted();
      return { status: "unavailable" };
    }
  };
}

function readerUrl(path) {
  if (typeof path !== "string" || !READER_PATH.test(path) || /[\\\p{Cc}]/u.test(path)) {
    throw new Error("Invalid Law Reader path");
  }
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !READER_PATH.test(url.pathname) || url.search) {
    throw new Error("Invalid Law Reader destination");
  }
  return url.pathname + url.hash;
}

function citationTarget(entry, anchor) {
  if (typeof entry.c !== "string" || typeof entry.b !== "string") throw new Error("Invalid citation metadata");
  return {
    citation: entry.c,
    book: entry.b,
    ...(typeof entry.h === "string" && entry.h ? { heading: entry.h } : {}),
    url: readerUrl(jumpTarget(entry, anchor)),
  };
}

async function goToCitation(loadCitations, citation, signal) {
  const list = await loadCitations();
  signal?.throwIfAborted();
  const { matches, anchor, jump } = lookup(list, citation);
  if (!matches.length) return { status: "no_match" };
  if (!jump) {
    return {
      status: "needs_choice",
      total: matches.length,
      choices: matches.slice(0, PAGE_SIZE).map(entry => citationTarget(entry, anchor)),
    };
  }
  const target = citationTarget(matches[0], anchor);
  signal?.throwIfAborted();
  location.assign(location.origin + target.url);
  return { status: "navigating", target };
}

async function search(query, signal) {
  const results = await searchPagefind(query, {}, signal);
  signal?.throwIfAborted();
  const { total, data } = await readPagefindPage(results);
  signal?.throwIfAborted();
  const hits = data.map(({ url, meta }) => {
    const hit = { url: readerUrl(pageUrl(url)) };
    for (const key of ["title", "book", "citation", "kind"]) {
      if (typeof meta?.[key] === "string" && meta[key]) hit[key] = meta[key];
    }
    return hit;
  });
  return { status: total ? "ok" : "no_match", total, hits };
}

export async function registerLawTools(context, loadCitations) {
  const registration = new AbortController();
  const options = { signal: registration.signal };
  try {
    await context.registerTool({
      name: "go_to_citation",
      description: "Open a Law Reader citation in the current tab. Supply the book or title when known. If the citation needs a choice, return matching references.",
      inputSchema: inputSchema("citation"),
      annotations: { untrustedContentHint: true },
      execute: toolExecution("citation", (citation, signal) => goToCitation(loadCitations, citation, signal)),
    }, options);
    await context.registerTool({
      name: "search",
      description: "Search the indexed NYC Charter, Administrative Code, and Rules by text. Return the first ten ranked Law Reader references and the total.",
      inputSchema: inputSchema("query"),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: toolExecution("query", search),
    }, options);
  } catch (error) {
    registration.abort();
    throw error;
  }
}
