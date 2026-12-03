/*
 * Readers for the pages of the review tools. They are asked in English (/en-US/), so the texts are the same for everybody.
 */
const parseHtml = (html) => new DOMParser().parseFromString(html, "text/html");
const clean = (node) => (node ? node.textContent.replace(/\s+/g, " ").trim() : "");
const lastSegment = (href) => href.split("?")[0].split("#")[0].replace(/\/+$/, "").split("/").pop();

/** "3 days", "1 hour", "2 weeks" -> milliseconds, null if the text is not understood. */
export function waitingMs(text) {
  const m = /(\d+)\s*(minute|hour|day|week|month|year)/i.exec(text || "");
  if (!m) {
    return null;
  }
  const unit = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3, year: 365 * 86400e3 }[m[2].toLowerCase()];
  return Number(m[1]) * unit;
}

/** The severity levels of the auto approved queue, the most severe first (the class of the weight on the page is risk-<level>). */
export const SEVERITIES = ["highest", "high", "medium", "low"];

/**
 * One page of /reviewers/queue/new or /updates: { items: [{ type ("Extension" or "Theme"), slug, name, version, waitingMs, flags } (only the types Extension and Theme)], next }
 * The auto approved queue (kind "auto_approved") has no type and no waiting time: its items have severity, weight and lastReview ("2 years ago", "" if never) instead.
 */
export function parseQueue(html, kind = "new") {
  const doc = parseHtml(html);
  const items = [];
  const risk = kind === "auto_approved";
  const heads = [...doc.querySelectorAll("table#addon-queue thead th")].map((th) => clean(th));
  const column = (name, fallback) => (heads.indexOf(name) === -1 ? fallback : heads.indexOf(name));
  for (const row of doc.querySelectorAll("table#addon-queue tbody > tr.addon-row")) {
    const link = [...row.querySelectorAll("a[href]")].find((a) => /\/reviewers\/review\/[^/]+\/?$/.test(a.getAttribute("href")));
    const em = link && link.querySelector("em");
    if (!link || !em) {
      continue;
    }
    const cells = row.querySelectorAll(":scope > td");
    const text = clean(cells[2]); // "Extension", "Theme (Static)", "Dictionary", ...
    const type = risk ? "Extension" : /Theme/i.test(text) ? "Theme" : /Extension/i.test(text) ? "Extension" : null;
    if (!type) {
      continue; // only extensions and themes are collected
    }
    const weight = risk ? row.querySelector("span[class^='risk-']") : null;
    const severity = weight ? weight.className.replace(/^risk-/, "") : null;
    const name = link.cloneNode(true);
    name.querySelector("em").remove();
    items.push({
      type,
      slug: lastSegment(link.getAttribute("href")),
      name: clean(name),
      version: clean(em),
      waitingMs: risk ? null : waitingMs(clean(cells[3])),
      ...(risk ? { severity: SEVERITIES.includes(severity) ? severity : null, weight: weight && /^\d+$/.test(clean(weight)) ? Number(clean(weight)) : null, lastReview: clean(cells[column("Last Review", 3)]) } : {}),
      flags: [...row.querySelectorAll("[title]")].map((e) => e.getAttribute("title")).filter((t) => t && !/^(WebExtension|Extension|Static Theme|Theme|Dictionary|Language Pack)$/i.test(t))
    });
  }
  const next = doc.querySelector("a[rel~='next'][href]");
  return { items, hasTable: !!doc.querySelector("table#addon-queue") || !!doc.querySelector(".queue-outer"), next: next ? next.getAttribute("href") : null };
}

/** Titles in the history of a version that are not a decision of a reviewer: notes, uploads and replies of the developer, the auto-approval remark. */
const NOT_A_REVIEW = /^(Version Notes|Notes for Reviewers|Source code uploaded|Approval notes changed|Developer Reply|Not Auto Approved Because|Auto.?[Aa]pproved.*)$/;

/**
 * The review page of an add-on: { versions: [{ version, status, handled (a reviewer has acted on it), submitted (when it was uploaded, as text with the time, "" if not on the page), fileId, fileName, sourceId }], requiresPayment (true, false or null if the page does not say), website, hasPrivacy, screenshots (their number), iconSrc (the icon of the add-on on this page, null if none), older }
 * Versions are in the order of the page (oldest first within a page, the newest page is the first). older is the address of the next page of history.
 */
export function parseReview(html) {
  const doc = parseHtml(html);
  const versions = [];
  for (const header of doc.querySelectorAll("table#review-files tr.listing-header")) {
    const body = header.nextElementSibling;
    const m = /^Version\s+(.+?)\s+·\s+(.+?)(?:\s+·\s+(.*))?$/.exec(clean(header));
    if (!m || !body) {
      continue;
    }
    const file = body.querySelector("a[href*='/downloads/file/']");
    const source = body.querySelector("a[href*='/downloads/source/']");
    const fileHref = file ? file.getAttribute("href") : "";
    // a reviewer action (Approved, Rejected, ...) is a row of the activity table with its own title, the notes and the submission have none
    const handled = [...body.querySelectorAll("table.activity th")].some((th) => clean(th) !== "" && !NOT_A_REVIEW.test(clean(th)));
    // the first row without a title of the activity is the submission: "By <name> on Nov. 22, 2026, 4 p.m."
    const row = [...body.querySelectorAll("table.activity tr")].find((tr) => tr.querySelector("th") && clean(tr.querySelector("th")) === "" && tr.querySelector("td"));
    const on = row ? / on (.+)$/.exec(clean(row.querySelector("td"))) : null;
    versions.push({
      submitted: on ? on[1] : "",
      handled,
      version: m[1],
      date: m[2],
      status: m[3] || "",
      fileId: (/\/downloads\/file\/(\d+)/.exec(fileHref) || [])[1] || "",
      fileName: fileHref ? decodeURIComponent(lastSegment(fileHref)) : "",
      sourceId: source ? (/\/downloads\/source\/(\d+)/.exec(source.getAttribute("href")) || [])[1] || "" : ""
    });
  }
  const older = doc.querySelector("#review-files-paginate a[rel~='prev'][href]");
  const payment = clean(doc.querySelector("tr.requires-payment td"));
  const website = doc.querySelector("table[itemtype] tr a[href^='http']");
  const icon = doc.querySelector("img.icon[src*='/addon_icons/']"); // the placeholder of add-ons without an icon (themes) is in /static/img/addon-icons/, not here
  return { versions, screenshots: doc.querySelectorAll("a.screenshot.thumbnail").length, iconSrc: icon ? icon.getAttribute("src") : null, requiresPayment: /^yes/i.test(payment) ? true : /^no/i.test(payment) ? false : null, website: website ? website.getAttribute("href") : null, hasPrivacy: !!doc.querySelector("a[href*='/reviewers/privacy/']"), older: older ? older.getAttribute("href") : null };
}

/** The privacy policy page: the HTML of the statement, "" if there is none. */
export function parsePrivacy(html) {
  const el = parseHtml(html).querySelector(".policy-statement");
  return el ? el.innerHTML : "";
}

/** The languages the listing of an add-on has texts in (the edit page of the developer hub): ["en-us", "de", ...]. */
export function parseLanguages(html) {
  const langs = new Set();
  for (const el of parseHtml(html).querySelectorAll("span[lang]")) {
    langs.add(el.getAttribute("lang").toLowerCase());
  }
  return [...langs].sort();
}

/** "Nov. 23, 2026" / "Sept. 5, 2026" / "June 3, 2026" (the date of a version on the review page) -> milliseconds of that day, local midnight. null if not understood. */
export function versionDate(text) {
  const m = /^([A-Za-z]+)\.?\s+(\d{1,2}),\s+(\d{4})$/.exec((text || "").trim());
  if (!m) {
    return null;
  }
  const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1].slice(0, 3).toLowerCase());
  return month < 0 ? null : new Date(Number(m[3]), month, Number(m[2])).getTime();
}

/** "Nov. 22, 2026, 4 p.m." / "Nov. 24, 2026, 10:11 a.m." / "Nov. 22, 2026, noon" -> milliseconds (local time, to the minute); a date alone gives that midnight. null if not understood. */
export function versionTime(text) {
  const m = /^(.+?\d{4})(?:,\s+(.+))?$/.exec((text || "").trim());
  const day = m ? versionDate(m[1]) : null;
  if (day === null || !m[2]) {
    return day;
  }
  const t = /^(?:(noon)|(midnight)|(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?)$/i.exec(m[2].trim());
  if (!t) {
    return day;
  }
  const hours = t[1] ? 12 : t[2] ? 0 : (Number(t[3]) % 12) + (t[5].toLowerCase() === "p" ? 12 : 0);
  return day + (hours * 60 + Number(t[4] || 0)) * 60e3;
}

/**
 * What is worth keeping of a listing page: the add-on's own part (name, summary, previews, details, description), a standalone page.
 * Left out: the navigation with the account of the viewer, the footer, the download and manage buttons, the lightbox, the dialogs and forms
 * and the version information (the older versions).
 */
export function listingContent(html) {
  const doc = parseHtml(html);
  // the parts of the add-on in the order of the page; the header with the name sits inside the navigation block, so the parts are picked, not the rest removed
  const parts = ["#addon", "section.previews", "aside.secondary", "section.primary.island:not(.more-island):not(.addon-description-header)"]
    .flatMap((selector) => [...doc.querySelectorAll(selector)])
    .filter((el, i, all) => !all.some((other) => other !== el && other.contains(el)));
  if (!parts.length) {
    return html; // not the page that was expected: kept as it is
  }
  for (const part of parts) {
    for (const el of part.querySelectorAll(".install-wrapper, .banner-box, .notice, .manage-button, a.collection-add, form, script, style, link, noscript, iframe, input")) {
      el.remove();
    }
  }
  const title = clean(doc.querySelector("title"));
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  return `<!DOCTYPE html>\n<html lang="${esc(doc.documentElement.getAttribute("lang") || "en")}">\n<head>\n<meta charset="utf-8">\n<title>${esc(title)}</title>\n<base href="https://addons.thunderbird.net/">\n</head>\n<body>\n${parts.map((p) => p.outerHTML).join("\n")}\n</body>\n</html>\n`;
}

/** The number of screenshots on a listing page (themes show them only there, the review page has none). */
export function listingScreenshots(html) {
  return parseHtml(html).querySelectorAll("#preview a.screenshot.thumbnail").length;
}

/** The address of the icon on a listing page (the large one), null if there is none. */
export function listingIcon(html) {
  const img = parseHtml(html).querySelector("img#addon-icon[src]");
  const src = img ? img.getAttribute("src") : null;
  return src && !/\/static\/img\/addon-icons\//.test(src) ? src : null; // the placeholder is not the icon of the add-on
}
