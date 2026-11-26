/*
 * The reviewer pages are read in English (the add-on asks for /en-US/ itself), so the pages you look at are switched to English as well.
 */
const m = /^\/([^/]+)(\/reviewers\/.*)$/.exec(location.pathname);
if (m && m[1] !== "en-US") {
  location.replace(`/en-US${m[2]}${location.search}${location.hash}`);
}
