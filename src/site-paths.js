// Where each record's page is on law.beta.nyc (issue #127). One copy of the rules, used by the
// site build (scripts/lib/site/model.js, which says why each path looks as it does) and by the
// server (siteUrl in corpus.ts), so a link in an answer is the page the build writes.
//
// Plain JavaScript in src/ on purpose: tsc copies it into dist/ for the server (allowJs), and
// the site build imports this file as it is, without needing dist/. No imports.

/** Every absolute URL on the site starts with this. */
export const SITE_BASE = "https://law.beta.nyc";

/** Each document's first path segment. */
export const BOOK_SLUGS = { charter: "charter", admin_code: "admin-code", rules: "rules" };

/** The title-like group for the Administrative Code's local-law chapters, one per year, in no title. */
export const LOCAL_LAWS_SLUG = "local-laws";

const SLUG_SAFE = /^[0-9a-z][0-9a-z.-]*$/;
/** @param {string} slug */
export const isSafeSlug = (slug) => SLUG_SAFE.test(slug);

/** "Chapter 2-A" → "2-a"; "Preamble" → "preamble". @param {string} citation */
export function chapterSlug(citation) {
  const m = /^Chapter (\S+)$/.exec(citation);
  const slug = (m ? m[1] : citation).toLowerCase().replace(/\s+/g, "-");
  if (!SLUG_SAFE.test(slug)) throw new Error(`chapter citation "${citation}" does not make a safe path`);
  return slug;
}

/** "§ 259" → "259"; "§ 20-t" → "20-t". @param {string} citation */
export function sectionSlug(citation) {
  const m = /^§\s*(\S+)$/.exec(citation);
  if (!m) throw new Error(`section citation "${citation}" is not "§ <number>"`);
  const slug = m[1].toLowerCase();
  if (!SLUG_SAFE.test(slug)) throw new Error(`section citation "${citation}" does not make a safe path`);
  return slug;
}

/**
 * A path segment for any section citation. "§ 28-101.1" → "28-101.1" (sectionSlug, as the
 * Charter), "L.L. 2016/002" → "ll-2016-002", "Section FC 101" → "fc-101", anything else
 * lowercased with each run of other characters made one hyphen.
 * @param {string} citation
 */
export function anySectionSlug(citation) {
  if (/^§\s*\S+$/.test(citation)) return sectionSlug(citation);
  const slug = String(citation)
    .toLowerCase()
    .replace(/^section\s+/, "")
    .replace(/^l\.l\.\s*/, "ll-")
    .replace(/[^0-9a-z.]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!SLUG_SAFE.test(slug)) throw new Error(`section citation "${citation}" does not make a safe path`);
  return slug;
}

/** A Rules chapter's path segment: "Chapter 18" → "18"; "Apartment & Loft Order #49 (2017)" → "apartment-loft-order-49-2017". @param {string} citation */
export function rulesChapterSlug(citation) {
  const m = /^Chapter (\S+)$/.exec(citation);
  if (m && SLUG_SAFE.test(m[1].toLowerCase())) return m[1].toLowerCase();
  return anySectionSlug(citation);
}

/**
 * What a Rules record is called inside its own title and chapter: "Title 19, Chapter 55,
 * Schedule A" in Title 19's Chapter 55 is "Schedule A"; "New York City Health Code, Title III,
 * Article 48" in the Health Code is "Title III, Article 48". Section citations are unchanged.
 * @param {string} citation
 * @param {string} titleNumber
 * @param {{ citation: string } | null} chapter
 */
export function localCitation(citation, titleNumber, chapter) {
  let c = String(citation);
  const t = `Title ${titleNumber}, `;
  if (c.toLowerCase().startsWith(t.toLowerCase())) c = c.slice(t.length);
  if (chapter && c.startsWith(`${chapter.citation}, `)) c = c.slice(chapter.citation.length + 2);
  return c;
}

/** A Rules section's path segment; a group record's keeps its chapter ("chapter-2-subchapter-b"). @param {{ citation: string, titleNumber?: string }} r */
export const rulesSectionSlug = (r) => anySectionSlug(localCitation(r.citation, String(r.titleNumber), null));

/**
 * The path segments of records that sit under one path: the citation's (`slugOf`), plus American
 * Legal's id for each of several records that make the same one. `byNumber` lists the records
 * that make each plain segment, in order.
 * @template {{ id: string }} R
 * @param {R[]} records
 * @param {(r: R) => string} slugOf
 * @returns {{ byNumber: Map<string, R[]>, slugs: Map<R, string> }}
 */
export function uniqueSlugs(records, slugOf) {
  /** @type {Map<string, R[]>} */
  const byNumber = new Map();
  for (const r of records) {
    const n = slugOf(r);
    const list = byNumber.get(n);
    if (list) list.push(r);
    else byNumber.set(n, [r]);
  }
  /** @type {Map<R, string>} */
  const slugs = new Map();
  for (const [n, list] of byNumber) for (const r of list) slugs.set(r, list.length === 1 ? n : `${n}-${r.id}`);
  return { byNumber, slugs };
}

/**
 * Each record's path on the site, by id, from the index alone. A record this cannot place (no
 * title recorded for it) has none. Throws on a citation that makes no safe path, as the build
 * does. test/site-data/site-links.test.js checks every record of the real index against the build.
 * @param {"charter" | "admin_code" | "rules"} corpus
 * @param {{ id: string, citation: string, level?: string, titleNumber?: string }[]} records the whole document
 * @returns {Map<string, string>}
 */
export function sitePaths(corpus, records) {
  // An index built before 0.7.0 marks no record as a chapter, so a chapter cannot be told from a
  // section: no paths at all. Every document built since has chapter records.
  if (!records.some((r) => r.level === "Chapter")) return new Map();
  const book = `/${BOOK_SLUGS[corpus]}`;
  /** @type {Map<string, typeof records>} */
  const under = new Map();
  for (const r of records) {
    const isChapter = r.level === "Chapter";
    let holder = book;
    if (corpus === "rules" || (corpus === "admin_code" && isChapter)) {
      const title = r.titleNumber?.toLowerCase() ?? (corpus === "admin_code" && /^\d{4}$/.test(r.citation) ? LOCAL_LAWS_SLUG : null);
      if (!title) continue;
      holder = `${book}/titles/${title}`;
    }
    const prefix = `${holder}/${isChapter ? "chapters" : "sections"}/`;
    const list = under.get(prefix);
    if (list) list.push(r);
    else under.set(prefix, [r]);
  }
  const out = new Map();
  for (const [prefix, list] of under) {
    const { slugs } = uniqueSlugs(list, (r) =>
      r.level === "Chapter"
        ? (corpus === "rules" ? rulesChapterSlug : chapterSlug)(r.citation)
        : corpus === "rules" ? rulesSectionSlug(r) : anySectionSlug(r.citation)
    );
    for (const [r, slug] of slugs) out.set(r.id, prefix + slug);
  }
  return out;
}
