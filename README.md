# ATN Review Collector

Collects what a review needs of the add-ons in one review queue of addons.thunderbird.net (New or Updates, chosen in the panel) and offers it as a zip per number of days in the queue.

## Zip layout

```
<slug>/
    <pending>.xpi                  the version that waits
    <pending source archive>       only if it has one
    last-approved/
        <approved>.xpi             the last approved version, if there is one
        <approved source archive>  only if it has one
    listing/
        info.json                  see below
        privacy-policy.html        only if the add-on has a privacy policy
        icon.png                   the icon of the add-on (large size), if it has one
        locales/
            en-us.html, de.html …  the listing pages, one per language the add-on has texts in (and en-us), only the part of the add-on (name, summary, previews, details, description), without navigation and version information
```

## info.json (formatVersion 1)

| Field | Meaning |
|---|---|
| `formatVersion` | 1. A field is added without a new number, one that changes its meaning or goes away gets a new number. |
| `complete` | `true` if everything that exists was downloaded. `false`: a file is missing or failed, so a missing file must not be read as "does not exist". |
| `slug`, `name` | The add-on. |
| `type` | `Extension` or `Theme` (from the type column of the queue). |
| `queue` | `new` or `updates`. |
| `reviewUrl` | The review page of the add-on. |
| `version` | The version that waits. |
| `lastApprovedVersion` | The last approved version, `null` if there is none. |
| `submitted` | When the version that waits was uploaded (UTC, to the minute, e.g. `2026-11-22T15:00:00.000Z`), from the history of the review page; resubmissions do not count, the earliest version after the last reviewer action does. If the page gives only a day, that day's midnight. |
| `daysInQueue` | Whole 24 hours from `submitted` until the zip was made (rounded down, like the queue page). |
| `notCollected` | `null`, or the reason why nothing could be collected: the add-on belongs to the reviewer, the site does not allow the review. It is not tried again until a new version comes. |
| `flags` | The icons of the queue row, for example `Sources provided`, `Needs Admin Code Review`. |
| `requiresPayment` | `true` or `false` as the review page says, `null` if it does not say. |
| `privacyPolicy` | `true` if the review page links a privacy policy (then `listing/privacy-policy.html` is there, unless `complete` is `false`), `false` if it does not. |
| `listingLanguages` | The languages the listing has texts in, as the developer edit page lists them (`en-us`, `de`, …). `listing/locales/` has one page per language, and always `en-us.html` (the fallback of the site). |
| `files` | Per file that may be missing, why: `saved`, `none` (the site has nothing: no icon of its own, no privacy policy), written only when seen on the site, `failed` (the site has it, the download failed, it is tried again), `pending` (not tried yet, or not known yet). Keys: `icon` (`listing/icon.*`), `privacyPolicy` (`listing/privacy-policy.html`), `listings` (one entry per language, e.g. `en-us` for `listing/locales/en-us.html`). `null` if nothing could be collected (`notCollected`). |
| `screenshotCount` | The number of screenshots of the listing (the images are not saved). |
| `website` | The homepage of the add-on. |

## Development

`npm run build` writes `dist/atn-review-collector_<version>.xpi` (the add-on for ATN, `src/` as it is).
