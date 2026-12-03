/*
 * The background page. It reads the two review queues (every 2 hours, and at start), and downloads what a review needs for every
 * add-on in them, slowly and one request at a time, into IndexedDB:
 *   - the XPI of the version that waits, and its source code archive (SCA)
 *   - the XPI of the last approved version, and its SCA
 *   - the privacy policy, if the add-on has one
 *   - the listing page in every language the add-on has texts in
 * Everything is asked from here with the session of the user (a fetch with host permission sends the cookies).
 * The pages of the queues show the state per add-on (content.js), the panel (panel.js) shows the groups and offers the zip files.
 */
import { crc32, zip } from "./lib/zip.js";
import * as db from "./lib/db.js";
import { backoffMs, checkDownload, NotReviewable, RateLimited, retryAfterMs } from "./lib/net.js";
import { listingContent, listingIcon, listingScreenshots, parseLanguages, parsePrivacy, parseQueue, parseReview, SEVERITIES, versionDate, versionTime } from "./lib/parse.js";

const ORIGIN = "https://addons.thunderbird.net";
const QUEUES = { new: "/en-US/reviewers/queue/new", updates: "/en-US/reviewers/queue/updates", auto_approved: "/en-US/reviewers/queue/auto_approved" };
// How the submission date is made; items with an older rule are looked at again (raise it when the rule changes).
const DATE_RULE = 3;
// Which files are collected; finished items made under an older rule get one full pass again (raise it when more files are wanted).
const FILES_RULE = 2;
const REFRESH_MINUTES = 120;
const WORK_MINUTES = 15; // retries what failed, and carries on after a restart
const REQUEST_DELAY_MS = 5000; // between two requests, the site is not ours
const MAX_HISTORY_PAGES = 5;

/** The queue the add-on works on: "new", "updates" or "auto_approved", null as long as the user has not chosen. The data of the other queue is kept, only not read, worked on or shown. */
let queue = null;
/** Add-ons that sit fewer days than this in the queue are neither shown nor downloaded (their data is kept). */
let minDays = 3;
/** In the auto approved queue the severity takes the place of the days: add-ons below this level (highest, high, medium, low) are neither shown nor downloaded. */
let minSeverity = "highest";
const queueReady = browser.storage.local.get(["collectorQueue", "collectorMinDays", "collectorMinSeverity", "collectorPausedUntil"]).then((v) => {
  if (Number.isFinite(v.collectorPausedUntil) && v.collectorPausedUntil > Date.now()) {
    status.pausedUntil = v.collectorPausedUntil; // a pause survives the unloading of this page
    browser.alarms.create("resume", { when: v.collectorPausedUntil });
  }
  queue = Object.hasOwn(QUEUES, v.collectorQueue) ? v.collectorQueue : null;
  if (SEVERITIES.includes(v.collectorMinSeverity)) {
    minSeverity = v.collectorMinSeverity;
  }
  if (Number.isInteger(v.collectorMinDays) && v.collectorMinDays >= 0) {
    minDays = v.collectorMinDays;
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const status = { refreshing: false, working: false, current: "", lastError: "", pausedUntil: 0 };
let slowDowns = 0; // answers in a row that asked us to slow down

// ── requests ───────────────────────────────────────────────────────────────────

let lastRequest = 0;
/** Nothing is sent until the given time, the work carries on by itself then. */
function pauseUntil(until) {
  status.pausedUntil = until;
  browser.alarms.create("resume", { when: until });
  browser.storage.local.set({ collectorPausedUntil: until }).catch(() => {});
}

async function request(path) {
  if (Date.now() < status.pausedUntil) {
    throw new RateLimited(status.pausedUntil);
  }
  const wait = lastRequest + REQUEST_DELAY_MS - Date.now();
  if (wait > 0) {
    await sleep(wait);
  }
  lastRequest = Date.now();
  const res = await fetch(new URL(path, ORIGIN).href, { credentials: "include" });
  lastRequest = Date.now();
  if (res.status === 429 || res.status === 503) {
    // the site asks us to slow down: stop everything for the time it names, else for a growing time
    pauseUntil(Date.now() + (retryAfterMs(res.headers.get("retry-after")) ?? backoffMs(slowDowns++)));
    throw new RateLimited(status.pausedUntil);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}`);
  }
  slowDowns = 0;
  if (res.redirected && !/\/reviewers\/queue/.test(path)) {
    if (/\/reviewers\/queue/.test(res.url) && /\/reviewers\/review\//.test(path)) {
      throw new NotReviewable("belongs to the reviewer: the site does not allow a review of your own add-on"); // the queue is where it sends you back to
    }
    if (/\/users\/login/.test(res.url)) {
      throw new Error(`redirected to ${new URL(res.url).pathname} (not logged in)`);
    }
  }
  return res;
}
/** The body of an answer, checked against what the site announced. */
async function body(res, options) {
  const blob = await res.blob();
  await checkDownload(res, blob, options);
  return blob;
}
const text = async (path) => (await body(await request(path))).text();

function fileNameOf(res, fallback) {
  const cd = res.headers.get("content-disposition") || "";
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd);
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  try {
    if (star) {
      return decodeURIComponent(star[1].trim());
    }
  } catch (e) {
    // fall through
  }
  if (plain) {
    return plain[1].trim();
  }
  const last = decodeURIComponent(new URL(res.url).pathname.split("/").filter(Boolean).pop() || "");
  return last || fallback;
}

/** Says what is being done now (the panel shows it below its button). */
function doing(what) {
  status.current = what;
  changed();
}
const ROLE_LABEL = { "pending-xpi": "the XPI", "pending-sca": "the source code archive", "approved-xpi": "the last approved XPI", "approved-sca": "the last approved source code archive", privacy: "the privacy policy", icon: "the icon" };
const roleLabel = (role) => ROLE_LABEL[role] || (role.startsWith("listing-") ? `the listing (${role.slice(8)})` : role);

// ── change notices ─────────────────────────────────────────────────────────────

let notifyTimer = null;
function changed() {
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(async () => {
    browser.runtime.sendMessage({ event: "changed" }).catch(() => {});
    for (const tab of await browser.tabs.query({ url: `${ORIGIN}/*/reviewers/queue/*` })) {
      browser.tabs.sendMessage(tab.id, { event: "changed" }).catch(() => {});
    }
  }, 300);
}

// ── refresh of the queues ──────────────────────────────────────────────────────

async function readQueue(path, kind) {
  const items = [];
  const seen = new Set();
  for (let page = 0; path && page < 20 && !seen.has(path); page++) {
    seen.add(path);
    doing(`Reading the review queue${page ? ` (page ${page + 1})` : ""}`);
    const parsed = parseQueue(await text(path), kind);
    if (!parsed.hasTable) {
      throw new Error("the page is not a review queue (logged out?)"); // never mistaken for an empty queue: everything would be deleted
    }
    items.push(...parsed.items);
    path = parsed.next;
  }
  return items;
}

/** Reads both queues and updates the list of items. Add-ons that are not in the queue any more are deleted, with their files. */
async function refresh() {
  await queueReady;
  if (status.refreshing || !queue) {
    return;
  }
  status.refreshing = true;
  changed();
  const kind = queue;
  try {
    const now = Date.now();
    const found = new Map();
    for (const it of await readQueue(QUEUES[kind], kind)) {
      found.set(it.slug, { ...it, kind });
    }
    for (const old of await db.getAll("items")) {
      if (old.kind !== kind || found.has(old.slug)) {
        continue; // the other queue is not touched
      }
      // it left the queue: it was reviewed (or withdrawn), so its data is not needed any more
      await db.deleteFilesOf(old.slug);
      await db.del("items", old.slug);
    }
    for (const it of found.values()) {
      const old = await db.get("items", it.slug);
      const estimate = it.waitingMs === null ? now : now - it.waitingMs; // only a first guess, the waiting time of the page is rounded
      if (old && old.version === it.version) {
        // the same version: it is checked again (a source archive may have been replaced), what is stored stays
        const stale = old.exact !== DATE_RULE; // the date was made by an older rule: a new guess from the queue until the review page is read again
        await db.put("items", { ...old, name: it.name, kind, type: it.type, flags: it.flags, severity: it.severity, weight: it.weight, lastReview: it.lastReview, inQueue: true, recheck: true, ...(stale ? { submittedAt: estimate, exact: false } : {}) });
      } else {
        if (old) {
          await db.deleteFilesOf(it.slug); // a new version of the same add-on: everything is new
        }
        await db.put("items", { slug: it.slug, name: it.name, kind, type: it.type, version: it.version, flags: it.flags, severity: it.severity, weight: it.weight, lastReview: it.lastReview, inQueue: true, submittedAt: estimate, state: "pending", firstSeen: now });
      }
    }
    await db.setMeta(`lastRefresh-${kind}`, now);
    status.lastError = "";
    for (const tab of await browser.tabs.query({ url: `${ORIGIN}/*/reviewers/queue/${kind}*` })) {
      if (!tab.discarded) {
        browser.tabs.reload(tab.id).catch(() => {}); // the page shows the new state, as it does after a manual reload
      }
    }
  } catch (e) {
    status.lastError = e instanceof RateLimited ? e.message : `Refresh failed: ${e.message}`;
  } finally {
    status.refreshing = false;
    status.current = "";
    changed();
  }
  work();
}

// ── downloads ──────────────────────────────────────────────────────────────────

async function saveFile(slug, role, ref, name, blob) {
  const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
  await db.put("files", { id: `${slug}|${role}`, slug, role, ref, name, size: blob.size, crc, blob, savedAt: Date.now() });
}

const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i; // a language goes into a request path
/** The languages of the listing pages that are taken: all the add-on has texts in, and en-us, the page the site falls back to. */
const listingLangs = (item) => [...new Set(["en-us", ...(item.rawLangs || []).filter((l) => LANG.test(l))])];

/** What the review page says, as a list of what is wanted: { role, ref, fetch(): { name, blob } }. */
async function wanted(item, review, files) {
  const list = [];
  const slug = item.slug;
  const pending = review.versions.find((v) => v.version === item.version) || [...review.versions].reverse().find((v) => /^Awaiting Review/i.test(v.status));
  if (!pending) {
    throw new Error(`version ${item.version} is not on the review page`);
  }
  // resubmissions do not count: the wait starts with the earliest version after the last reviewer action
  // (the auto approved queue has no waiting time: the date is the one of the version itself)
  let first = review.versions.indexOf(pending);
  while (!byRisk(item) && first > 0 && !review.versions[first - 1].handled && !/^Approved/i.test(review.versions[first - 1].status)) {
    first--;
  }
  const date = (() => { const v = review.versions[first >= 0 ? first : 0]; return versionTime(v.submitted) ?? versionDate(v.date); })();
  if (date !== null) {
    item.submittedAt = date; // the date of the version on the review page does not move, the groups are made from it
    item.exact = DATE_RULE;
    await db.put("items", item);
  } else if (byRisk(item)) {
    item.exact = DATE_RULE;
    await db.put("items", item);
  }
  if (!eligible(item)) {
    return null; // not long enough in the queue (or not severe enough), the files are not downloaded
  }
  // the last approved version: the newest other one; in the auto approved queue the pending version is approved itself, so the one before it
  const approved = byRisk(item)
    ? review.versions.slice(0, Math.max(review.versions.indexOf(pending), 0)).reverse().find((v) => /^Approved/i.test(v.status))
    : [...review.versions].reverse().find((v) => /^Approved/i.test(v.status) && v !== pending);
  // what goes into info.json of the add-on folder of the zip
  item.hasIcon = !!review.iconSrc; // for the file states of info.json
  item.info = { requiresPayment: review.requiresPayment, privacyPolicy: review.hasPrivacy, screenshotCount: review.screenshots, website: review.website, lastApprovedVersion: approved ? approved.version : null };
  for (const [prefix, v] of [["pending", pending], ["approved", approved]]) {
    if (!v) {
      continue;
    }
    if (v.fileId) {
      list.push({ role: `${prefix}-xpi`, ref: v.fileId, version: v.version, fetch: async () => {
        const res = await request(`/thunderbird/downloads/file/${v.fileId}/${encodeURIComponent(v.fileName)}?src=reviewer`);
        return { name: v.fileName || fileNameOf(res, `${slug}-${v.version}.xpi`), blob: await body(res, { zip: true }) };
      } });
    }
    if (v.sourceId) {
      list.push({ role: `${prefix}-sca`, ref: v.sourceId, version: v.version, fetch: async () => {
        const res = await request(`/thunderbird/downloads/source/${v.sourceId}`);
        return { name: fileNameOf(res, `${slug}-${v.version}-source`), blob: await body(res) };
      } });
    }
  }
  if (review.hasPrivacy) {
    list.push({ role: "privacy", ref: pending.version, version: pending.version, fetch: async () => {
      const html = parsePrivacy(await text(`/en-US/reviewers/privacy/${slug}`));
      if (!html) {
        throw new Error("no privacy policy text");
      }
      return { name: "privacy-policy.html", blob: new Blob([`<!DOCTYPE html><meta charset="utf-8"><title>Privacy policy ${item.name}</title><div>${html}</div>`], { type: "text/html" }) };
    } });
  }
  if (!item.rawLangs) {
    doing(`${item.name}: reading the list of languages`);
    item.rawLangs = parseLanguages(await text(`/en-US/developers/addon/${slug}/edit`)); // as the edit page has them, for info.json
    await db.put("items", item);
  }
  for (const lang of listingLangs(item)) {
    list.push({ role: `listing-${lang}`, ref: `${pending.version}|content2`, version: pending.version, fetch: async () => { // "content": only the part of the add-on is kept, not the whole page
      const res = await request(`/${lang}/thunderbird/addon/${slug}/`);
      return { name: `${lang}.html`, blob: new Blob([listingContent(await (await body(res)).text())], { type: "text/html" }) };
    } });
  }
  if (review.iconSrc) {
    // the large icon of the en-us listing (the review page only has a small one, its address says when the icon changed)
    list.push({ role: "icon", ref: review.iconSrc, version: pending.version, fetch: async () => {
      const have = await db.get("files", `${slug}|listing-en-us`); // stored by the step before, if that worked
      const src = listingIcon(have ? await have.blob.text() : await text(`/en-us/thunderbird/addon/${slug}/`));
      if (!src) {
        return null; // the listing shows no icon of its own: nothing to save, not a failure
      }
      const res = await request(src);
      const ext = (/\.([a-z0-9]{2,4})(?:\?|$)/i.exec(new URL(src, ORIGIN).pathname + "?") || [])[1] || "png";
      return { name: `icon.${ext.toLowerCase()}`, blob: await body(res) };
    } });
  }
  return list;
}

async function processItem(slug) {
  let item = await db.get("items", slug);
  const stored = new Map((await db.filesOf(slug)).map((f) => [f.role, f]));
  // A finished add-on is only looked at again for its source archive: the XPIs of a version cannot change (a new version is a new entry
  // of the queue), but a source archive can be uploaded afterwards. So the newest page of the review is read and the archive compared.
  const light = item.state === "done" && item.recheck && item.exact === DATE_RULE && item.filesRule === FILES_RULE;
  if (!light) {
    item = { ...item, state: "downloading", error: "", done: 0, total: 0 };
    await db.put("items", item);
    changed();
  }
  try {
    // the review page: the newest page of the history, and older ones only to find an approved version
    doing(`${item.name}: ${light ? "checking for a new source code archive" : "reading the review page"}`);
    let review = parseReview(await text(`/en-US/reviewers/review/${slug}`));
    if (light) {
      const waiting = review.versions.find((v) => v.version === item.version);
      const have = stored.get("pending-sca");
      if (waiting && (waiting.sourceId || "") === (have ? have.ref : "")) {
        item.recheck = false;
        item.checkedAt = Date.now();
        await db.put("items", item); // nothing new
        return;
      }
      item = { ...item, state: "downloading", error: "", done: 0, total: 0 }; // the archive is new, replaced or gone: the normal pass
      await db.put("items", item);
      changed();
    }
    for (let i = 1; i < MAX_HISTORY_PAGES && review.older && !review.versions.some((v) => /^Approved/i.test(v.status) && !(byRisk(item) && v.version === item.version)); i++) {
      doing(`${item.name}: reading older review history`);
      const more = parseReview(await text(review.older));
      review = { ...more, versions: [...more.versions, ...review.versions], screenshots: review.screenshots, iconSrc: review.iconSrc, requiresPayment: review.requiresPayment, website: review.website, hasPrivacy: review.hasPrivacy };
    }
    const list = await wanted(item, review, stored);
    if (list === null) {
      item.state = "young";
      item.total = 0;
      item.done = 0;
      item.recheck = false;
      item.checkedAt = Date.now();
      await db.put("items", item);
      status.current = "";
      changed();
      return;
    }
    item.total = list.length;
    let failed = "";
    const none = {}; // roles the site has nothing for, for info.json
    const failedRoles = [];
    for (const w of list) {
      const have = stored.get(w.role);
      if (have && have.ref === w.ref) {
        item.done++;
        continue;
      }
      try {
        doing(`${item.name}: downloading ${roleLabel(w.role)} (${item.done + 1} of ${list.length})`);
        const got = await w.fetch();
        if (got) {
          await saveFile(slug, w.role, w.ref, got.name, got.blob);
        } else {
          none[w.role] = true;
          if (have) {
            await db.del("files", have.id); // an older file of this role is outdated
          }
        }
        item.done++;
      } catch (e) {
        if (e instanceof RateLimited) {
          throw e;
        }
        failed = `${w.role}: ${e.message}`;
        failedRoles.push(w.role);
      }
      await db.put("items", item);
      changed();
    }
    for (const [role, f] of stored) {
      if (!list.some((w) => w.role === role)) {
        await db.del("files", f.id); // the source archive was removed, or a newer one replaced the role
      }
    }
    item.state = failed ? "error" : "done";
    item.error = failed;
    if (!failed) {
      item.filesRule = FILES_RULE;
    }
    item.none = none;
    item.failedRoles = failedRoles;
  } catch (e) {
    if (e instanceof RateLimited) {
      // not a failure of the add-on: it is done again after the pause, what is stored stays
      await db.put("items", { ...item, state: "pending", error: "" });
      status.current = "";
      changed();
      throw e;
    }
    if (e instanceof NotReviewable) {
      item.state = "own"; // not scanned again (until a new version comes), and noted in info.json
      item.error = e.message;
    } else {
      item.state = "error";
      item.error = e.message;
    }
  }
  item.recheck = false;
  item.checkedAt = Date.now();
  await db.put("items", item);
  status.current = "";
  changed();
}

/** Goes through the items that need work, oldest in the queue first. One at a time. */
async function work() {
  await queueReady;
  if (status.working || !queue || Date.now() < status.pausedUntil) {
    return;
  }
  status.working = true;
  try {
    for (;;) {
      const todo = (await db.getAll("items")).filter((i) => i.inQueue && i.kind === queue && i.state !== "own" && eligible(i) && (i.state !== "done" || i.recheck) && !(i.state === "error" && Date.now() - (i.checkedAt || 0) < (/^redirected/.test(i.error) ? REFRESH_MINUTES : 5) * 60e3));
      if (!todo.length) {
        break;
      }
      todo.sort((a, b) => (queue === "auto_approved" ? (b.weight || 0) - (a.weight || 0) : a.submittedAt - b.submittedAt)); // the heaviest first in the auto approved queue, else the longest waiting
      await processItem(todo[0].slug);
    }
  } catch (e) {
    if (!(e instanceof RateLimited)) {
      throw e;
    }
  } finally {
    status.working = false;
    changed();
  }
}

// ── zip of a group ─────────────────────────────────────────────────────────────

const DAY = 86400e3;
/** Is the item long enough in the queue? Until the exact date is known from the review page, one day less is enough to have a look at it. */
const eligible = (item) => (byRisk(item) ? severe(item) : daysIn(item) >= (item.exact === DATE_RULE ? minDays : Math.max(0, minDays - 1)));
const visible = (item) => item.inQueue && item.kind === queue && (byRisk(item) ? severe(item) : daysIn(item) >= minDays);
/** The auto approved queue is grouped by severity, the others by days. */
const byRisk = (item) => item.kind === "auto_approved";
const severe = (item) => SEVERITIES.includes(item.severity) && SEVERITIES.indexOf(item.severity) <= SEVERITIES.indexOf(minSeverity);
const groupOf = (item) => (byRisk(item) ? item.severity : daysIn(item));

/** The days an item sits in the queue: whole 24 hours since its submission, rounded down (the way the queue page counts). */
const daysIn = (item, now = Date.now()) => Math.max(0, Math.floor((now - item.submittedAt) / DAY));
const safe = (s) => String(s).replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^\.+/, "_"); // no path parts, no leading dots

/** The content of info.json of one add-on, from its item and its stored files. */
async function buildInfo(item, files) {
  const listing = files.find((f) => f.role === "listing-en-us");
  if (item.info && !item.info.screenshotCount && listing) {
    item.info = { ...item.info, screenshotCount: listingScreenshots(await listing.blob.text()) }; // themes: the review page has no screenshots
  }
  // per file (onSite: true, false, or undefined if not known): saved, none (seen on the site: nothing there), failed (it has, but the download failed), pending (not tried yet)
  const state = (role, onSite) => files.some((f) => f.role === role) ? "saved" : onSite === false || (item.none && item.none[role]) ? "none" : item.failedRoles && item.failedRoles.includes(role) ? "failed" : "pending";
  const langs = listingLangs(item);
  const fileStates = item.state === "own" ? null : {
    icon: state("icon", item.hasIcon), // undefined for items stored before this was recorded: "pending", never a guessed "none"
    privacyPolicy: state("privacy", item.info ? item.info.privacyPolicy : undefined),
    listings: Object.fromEntries(langs.map((l) => [l, state(`listing-${l}`, true)]))
  };
  return {
    formatVersion: 1,
    complete: item.state === "done", // false: something is missing or failed, see the README
    slug: decodeURIComponent(item.slug),
    name: item.name,
    type: item.type || null, // Extension or Theme
    queue: item.kind,
    reviewUrl: `${ORIGIN}/en-US/reviewers/review/${item.slug}`,
    version: item.version,
    lastApprovedVersion: null,
    submitted: new Date(item.submittedAt).toISOString(),
    daysInQueue: byRisk(item) ? null : daysIn(item), // the auto approved queue has no waiting time
    severity: item.severity || null, // auto approved queue: highest, high, medium or low (the colour of the weight on the queue page)
    weight: item.weight ?? null,
    lastReview: item.lastReview || null, // auto approved queue: when the add-on was last reviewed, as the queue page says ("2 years ago")
    notCollected: item.state === "own" ? item.error : null, // why nothing could be collected: the add-on belongs to the reviewer
    flags: item.flags || [], // the icons of the queue row, for example "Sources provided"
    requiresPayment: null,
    privacyPolicy: null,
    screenshotCount: null,
    listingLanguages: item.rawLangs || null,
    files: fileStates,
    website: null,
    ...item.info
  };
}

async function downloadGroup(group) {
  await queueReady;
  const items = (await db.getAll("items")).filter((i) => visible(i) && groupOf(i) === group);
  const entries = [];
  for (const item of items) {
    const dir = safe(decodeURIComponent(item.slug));
    const files = await db.filesOf(item.slug);
    for (const f of files) {
      // the waiting version directly in the folder of the add-on; the last approved version, and the listing (with the privacy policy, the icon and the languages) in folders of their own
      const folder = f.role.startsWith("approved-") ? "last-approved" : f.role.startsWith("listing-") ? "listing/locales" : f.role === "icon" || f.role === "privacy" ? "listing" : "";
      entries.push({ name: `${dir}/${folder ? `${folder}/` : ""}${safe(f.name)}`, blob: f.blob, crc: f.crc });
    }
    const info = new Blob([JSON.stringify(await buildInfo(item, files), null, 2) + "\n"], { type: "application/json" });
    entries.push({ name: `${dir}/listing/info.json`, blob: info, crc: crc32(new Uint8Array(await info.arrayBuffer())) });
  }
  if (!entries.length) {
    throw new Error("nothing downloaded yet in this group");
  }
  const blob = zip(entries);
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`; // local time, so every zip has its own name
  try {
    await browser.downloads.download({ url, filename: `atn-review-${queue}-${stamp}-${queue === "auto_approved" ? group : `${group}-days`}.zip`, saveAs: true });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60e3);
  }
  return entries.length;
}

// ── messages and schedule ──────────────────────────────────────────────────────

async function overview() {
  await queueReady;
  const items = (await db.getAll("items")).filter((i) => i.inQueue && i.kind === queue);
  return {
    now: Date.now(),
    queue,
    minDays,
    minSeverity,
    lastRefresh: queue ? (await db.getMeta(`lastRefresh-${queue}`)) || null : null,
    pausedUntil: status.pausedUntil > Date.now() ? status.pausedUntil : null,
    refreshing: status.refreshing,
    working: status.working,
    current: status.current,
    error: status.lastError,
    items: items.map((i) => ({ visible: visible(i), slug: i.slug, name: i.name, version: i.version, kind: i.kind, days: daysIn(i), group: groupOf(i), severity: i.severity || null, weight: i.weight ?? null, lastReview: i.lastReview || "", submittedAt: i.submittedAt, state: i.state, done: i.done || 0, total: i.total || 0, error: i.error || "", flags: i.flags || [] }))
  };
}

function onMessage(msg) {
  switch (msg && msg.cmd) {
    case "overview":
      return overview();
    case "refresh":
      refresh();
      return Promise.resolve({ ok: true });
    case "download":
      if (queue === "auto_approved" ? !SEVERITIES.includes(msg.group) : !Number.isInteger(msg.group)) {
        return Promise.resolve({ ok: false, error: "unknown group" });
      }
      return downloadGroup(msg.group).then((n) => ({ ok: true, files: n }), (e) => ({ ok: false, error: e.message }));
    case "setQueue":
      if (!Object.hasOwn(QUEUES, msg.queue)) {
        return Promise.resolve({ ok: false });
      }
      queue = msg.queue;
      return browser.storage.local.set({ collectorQueue: queue }).then(() => {
        changed();
        refresh();
        return { ok: true };
      });
    case "setMinDays": {
      const n = Number(msg.days);
      if (!Number.isInteger(n) || n < 0 || n > 365) {
        return Promise.resolve({ ok: false });
      }
      minDays = n;
      return browser.storage.local.set({ collectorMinDays: n }).then(() => {
        changed();
        work();
        return { ok: true };
      });
    }
    case "setMinSeverity":
      if (!SEVERITIES.includes(msg.severity)) {
        return Promise.resolve({ ok: false });
      }
      minSeverity = msg.severity;
      return browser.storage.local.set({ collectorMinSeverity: minSeverity }).then(() => {
        changed();
        work();
        return { ok: true };
      });
    case "wipe":
      return db.wipe().then(() => { changed(); return { ok: true }; });
    default:
      return undefined;
  }
}
browser.runtime.onMessage.addListener(onMessage);

browser.alarms.create("refresh", { periodInMinutes: REFRESH_MINUTES });
browser.alarms.create("work", { periodInMinutes: WORK_MINUTES });
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "refresh") {
    refresh();
  } else if (alarm.name === "resume") {
    status.lastError = "";
    startup();
  } else {
    work();
  }
});

// a start of the browser, an installation or a reload of the add-on, and the end of a pause: refresh if the last refresh is old, else carry on
async function startup() {
  await queueReady;
  if (!queue) {
    return; // the panel asks for the choice first
  }
  const last = (await db.getMeta(`lastRefresh-${queue}`)) || 0;
  if (Date.now() - last > (REFRESH_MINUTES - 5) * 60e3) {
    refresh();
  } else {
    work();
  }
}
startup();
