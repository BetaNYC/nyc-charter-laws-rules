// The site's fixed settings (issue #62). One place for the address and the name.

import { SITE_BASE, BOOK_SLUGS } from "../../../src/site-paths.js";

/** Every absolute URL (canonical links, sitemaps, structured data) starts with this. */
export { SITE_BASE };

/** The site's name, at the end of every page title. */
export const SITE_NAME = "BetaNYC Law Reader";

/** The short name in the top bar, next to the BetaNYC wordmark. */
export const SITE_SHORT_NAME = "Law Reader";

export const REPO_URL = "https://github.com/BetaNYC/nyc-charter-laws-rules";

/** The MCP server on npm, which gives AI assistants the same text. */
export const NPM_URL = "https://www.npmjs.com/package/@betanyc/nyc-charter-laws-rules";

/**
 * The visit counter (GoatCounter, no cookies): site/assets/betanyc-count.js, an unchanged copy of
 * BetaNYC's shared snippet, loaded once on every page (layout.js). It sends only host + path (no
 * ?query, so no search text, and no #hash), the title, the referring site and screen width, to
 * COUNTER_ORIGIN, and counts only on law.beta.nyc, never on localhost. A page with a content
 * security policy allows COUNTER_ORIGIN for img-src and connect-src (static-build.js inboxCsp).
 */
export const COUNTER_SCRIPT = "/assets/betanyc-count.js";
export const COUNTER_ORIGIN = "https://betanyc.goatcounter.com";

/**
 * Chrome's WebMCP origin trial token for law.beta.nyc (#103). With it, ordinary Chrome (149 and
 * later, while the trial runs) offers the page's WebMCP tools (site/assets/webmcp.js) without the
 * test flag. layout.js puts it on every page as <meta http-equiv="origin-trial">, since GitHub
 * Pages sends no headers. Empty: no tag, and only Chrome with chrome://flags/#enable-webmcp-testing
 * shows the tools.
 *
 * Registered by Noel on 2026-12-10 at
 * https://developer.chrome.com/origintrials/#/register_trial/4163014905550602241 for the origin
 * https://law.beta.nyc (no subdomains, no third parties). It is public by design (it ships in every
 * page) and works only on that origin. An expired or wrong token is ignored, and the site works as
 * without one.
 *
 * IT EXPIRES ON MARCH 29, 2027 (WEBMCP_ORIGIN_TRIAL_EXPIRES). Renew before then: Chrome emails the
 * person who registered a renewal link, and the new token replaces this one. Update the date with
 * it; a test checks that the two match.
 */
export const WEBMCP_ORIGIN_TRIAL_TOKEN =
  "Aq30aMjCeq3loQWnnPRSkCrOkXbaQNJW301puZZ1QjzAuEUz/GRdkzwRZ0rpG2lB5V4wft0NENVmA04Orf8HjAgAAABMeyJvcmlnaW4iOiJodHRwczovL2xhdy5iZXRhLm55Yzo0NDMiLCJmZWF0dXJlIjoiV2ViTUNQIiwiZXhwaXJ5IjoxODA2MzY0ODAwfQ==";
/** When the token above stops working, from its own payload (1806364800 = 2027-03-30 00:00 UTC). */
export const WEBMCP_ORIGIN_TRIAL_EXPIRES = "2027-03-30T00:00:00.000Z";

/**
 * The books on the site: the Charter (Phase 2), the Administrative Code and the Rules (Phase 5,
 * #65). `label` starts page titles ("NYC Charter § 259: ..."); `name` is the book's full
 * name; `short` is the top bar's link; `long` is the name in running text ("the Administrative
 * Code"); `official` is the bold line's name for the official copy.
 */
export const BOOKS = {
  charter: {
    corpus: "charter",
    slug: BOOK_SLUGS.charter,
    label: "NYC Charter",
    name: "New York City Charter",
    short: "Charter",
    long: "Charter",
    aml: "NYCcharter",
    official: "The official Charter",
  },
  // The Administrative Code, titles first. `titles` switches model.js to the title > chapter
  // layout; `source` is its id in DATA-SOURCES.json.
  admin_code: {
    corpus: "admin_code",
    slug: BOOK_SLUGS.admin_code,
    source: "admin-code",
    label: "NYC Administrative Code",
    name: "New York City Administrative Code",
    short: "Admin Code",
    long: "Administrative Code",
    aml: "NYCadmin",
    official: "The official Administrative Code",
    titles: true,
  },
  // The Rules of the City of New York, titles first. Each title restarts its chapter and section
  // numbers, so `rcny` makes model.js lay it out per title (layoutRules): paths and citations
  // come from each record's `titleNumber` ("15 RCNY § 1-01"), which the index has since 0.7.0
  // (#59). An index without it is not built (build.js rulesReady). `latestUrl` is where the City
  // posts current rules (src/tools.ts FOOTER: "For the latest rules information, see ...").
  rules: {
    corpus: "rules",
    slug: BOOK_SLUGS.rules,
    source: "rules",
    label: "NYC Rules",
    name: "Rules of the City of New York",
    short: "Rules",
    long: "Rules",
    aml: "NYCrules",
    official: "The official Rules",
    titles: true,
    rcny: true,
    latestUrl: "https://rules.cityofnewyork.us",
  },
};

/** Absolute URL for a site path ("/charter/sections/259"). */
export function absoluteUrl(path) {
  return SITE_BASE + path;
}

/**
 * The books build-site builds, in order, unless told otherwise (--charter-only). The Rules are
 * left out of a build whose index has no titles yet (build.js rulesReady).
 */
export const DEFAULT_BOOKS = ["charter", "admin_code", "rules"];
