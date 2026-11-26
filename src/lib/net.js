/*
 * Pure helpers for the requests: how long the site wants us to wait, how long we wait if it does not say, and the check of a download.
 */

const MIN_PAUSE_MS = 30e3;
const MAX_PAUSE_MS = 6 * 3600e3;
const clamp = (ms) => Math.min(Math.max(ms, MIN_PAUSE_MS), MAX_PAUSE_MS);

/** The Retry-After header (seconds or an HTTP date) in milliseconds, null if it is missing or not understood. */
export function retryAfterMs(header, now = Date.now()) {
  if (!header) {
    return null;
  }
  const value = String(header).trim();
  if (/^\d+$/.test(value)) {
    return clamp(Number(value) * 1000);
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : clamp(date - now);
}

/** The wait after the step-th answer in a row that asked us to slow down (step 0, 1, 2 ...): 1, 2, 4 ... minutes, at most 30 minutes. */
export function backoffMs(step) {
  return Math.min(60e3 * 2 ** step, 30 * 60e3);
}

/** The answer of the site that stops the work: thrown by the requests, ends the pass, and carries the time until which nothing is sent. */
export class RateLimited extends Error {
  constructor(until) {
    super(`the site asked to slow down, paused until ${new Date(until).toLocaleTimeString()}`);
    this.until = until;
  }
}

/** The review page of an add-on that belongs to the reviewer: the site sends them back to the queue (no review of your own add-ons). Not retried. */
export class NotReviewable extends Error {}

/**
 * Throws if a downloaded blob is not what the site announced: empty, shorter or longer than Content-Length (not checked when the
 * answer was encoded in transit, the length is then the one of the encoded data), and, with { zip: true }, not starting like a zip file (an XPI).
 */
export async function checkDownload(res, blob, { zip = false } = {}) {
  if (blob.size === 0) {
    throw new Error("empty download");
  }
  const announced = res.headers.get("content-length");
  if (announced !== null && !res.headers.get("content-encoding") && /^\d+$/.test(announced) && Number(announced) !== blob.size) {
    throw new Error(`incomplete download (got ${blob.size} of ${announced} bytes)`);
  }
  if (zip) {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) {
      throw new Error("the download is not a zip file");
    }
  }
}
