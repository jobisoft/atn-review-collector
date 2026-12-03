/*
 * Runs on the review queue pages. Puts the state of the collection in front of the name of every add-on:
 * in front of the name, on the same line, a green check (downloaded), a spinner (downloading) or a red cross (not downloaded, hover for the reason).
 */
(() => {
  if (globalThis.__atnCollectorMarkers) {
    return;
  }
  globalThis.__atnCollectorMarkers = true;

  const style = document.createElement("style");
  style.textContent = `
    .atn-state { display: inline-block; margin-right: .4em; font-weight: bold; line-height: 1; min-width: 1em; text-align: center; vertical-align: baseline; }
    .atn-state.done { color: #2e8b57; }
    .atn-state.waiting { color: #888; }
    .atn-state.own { color: #888; }
    .atn-state.error { color: #c0392b; }
    .atn-state.busy { width: .9em; height: .9em; min-width: 0; vertical-align: -.1em; box-sizing: border-box; border: 2px solid #8884; border-top-color: #2f5d9e; border-radius: 50%; animation: atn-spin .8s linear infinite; }
    @keyframes atn-spin { to { transform: rotate(360deg); } }`;
  document.head.append(style);

  const slugOf = (a) => a.getAttribute("href").split("?")[0].replace(/\/+$/, "").split("/").pop();

  function mark(el, item) {
    let cls = "waiting";
    let symbol = "⏳";
    let title = "Waiting to be downloaded";
    if (item && item.state === "done") {
      cls = "done";
      symbol = "✓";
      title = `Downloaded (${item.total} files)`;
    } else if (item && item.state === "downloading") {
      cls = "busy";
      symbol = "";
      title = `Downloading ${item.done}/${item.total}`;
    } else if (item && item.state === "own") {
      cls = "own";
      symbol = "–";
      title = `Not collected: ${item.error}`;
    } else if (item && item.state === "error") {
      cls = "error";
      symbol = "✗";
      title = `Failed: ${item.error}`;
    }
    el.className = `atn-state ${cls}`;
    el.textContent = symbol;
    el.title = title;
  }

  async function update() {
    let overview;
    try {
      overview = await browser.runtime.sendMessage({ cmd: "overview" });
    } catch (e) {
      return;
    }
    const kind = /\/reviewers\/queue\/(new|updates|auto_approved)/.exec(location.pathname);
    const bySlug = new Map(overview.items.map((i) => [i.slug, i]));
    if (!kind || kind[1] !== overview.queue) {
      document.querySelectorAll(".atn-state").forEach((el) => el.remove()); // the other queue is not collected
      return;
    }
    const rows = [];
    for (const row of document.querySelectorAll("table#addon-queue tbody > tr.addon-row")) {
      const link = [...row.querySelectorAll("a[href]")].find((a) => /\/reviewers\/review\/[^/]+\/?$/.test(a.getAttribute("href")));
      if (!link) {
        continue;
      }
      let el = row.querySelector(".atn-state");
      const item = bySlug.get(slugOf(link));
      rows.push({ row, item });
      if (!item || !item.visible) {
        if (el) {
          el.remove(); // not long enough in the queue: nothing is collected
        }
        continue;
      }
      if (!el) {
        el = document.createElement("span");
        link.prepend(el); // inside the link and in front of the text, so the row stays one line
      }
      mark(el, item);
    }
    if (overview.queue !== "auto_approved") {
      arrange(rows); // the auto approved queue keeps the order of the page
    }
  }

  // the rows in the order and with the waiting time of the panel groups (the age of the earliest submission nobody has reviewed), oldest first
  function arrange(rows) {
    for (const { row, item } of rows) {
      const cell = row.querySelectorAll(":scope > td")[3];
      if (cell && item) {
        if (!cell.dataset.atnPage) {
          cell.dataset.atnPage = cell.textContent.trim(); // what the queue page said
        }
        if (item.days > 0) {
          cell.textContent = item.days === 1 ? "1 day" : `${item.days} days`; // under a day the hours of the page say more
          cell.title = `The queue page says: ${cell.dataset.atnPage}`;
        }
      }
    }
    const order = [...rows].sort((a, b) => (b.item ? b.item.days : -1) - (a.item ? a.item.days : -1) || (a.item && b.item ? a.item.submittedAt - b.item.submittedAt || a.item.name.localeCompare(b.item.name) : 0));
    const body = order.length ? order[0].row.parentElement : null;
    for (const { row } of order) {
      body.append(row); // moves it to the end, so the rows end up in this order
    }
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg && msg.event === "changed") {
      update();
    }
  });
  update();
})();
