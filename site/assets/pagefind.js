// Shared browser access to the generated static index.
export const PAGE_SIZE = 10;

let pagefind;
export function getPagefind() {
  pagefind ??= import("/pagefind/pagefind.js").then(async (engine) => {
    await engine.options({ excerptLength: 30 });
    return engine;
  }).catch((error) => {
    pagefind = undefined;
    throw error;
  });
  return pagefind;
}

export async function searchPagefind(query, filters = {}, signal) {
  const engine = await getPagefind();
  signal?.throwIfAborted();
  const options = {};
  for (const [key, values] of Object.entries(filters)) options[key] = { any: values };
  return engine.search(query, { filters: options });
}

export async function readPagefindPage(search, requestedPage = 1) {
  const total = search.results.length;
  const pages = Math.ceil(total / PAGE_SIZE);
  const page = Math.min(requestedPage, pages || 1);
  const slice = search.results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const data = await Promise.all(slice.map((result) => result.data()));
  return { total, pages, page, data };
}
