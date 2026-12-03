/*
 * The control panel of the add-on, in the pages of the review tools: a button in the corner opens a panel with the groups of waiting
 * add-ons, the zip downloads and the settings. (There is no toolbar button.)
 */
(() => {
  if (globalThis.__atnCollectorPanel) {
    return;
  }
  globalThis.__atnCollectorPanel = true;

  const host = document.createElement("div");
  host.id = "atn-collector-panel";
  const shadow = host.attachShadow({ mode: "closed" }); // closed: the scripts of the page cannot reach into the panel
  const template = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .root { --bg: #fff; --fg: #1c1b22; --muted: #5b5b66; --line: #d7d7db; --panel: #f5f5f7; --accent: #2f5d9e; --accent-fg: #fff; --ok: #2e8b57; --bad: #c0392b;
        position: fixed; right: 16px; top: 16px; z-index: 2147483000; font: 13px system-ui, sans-serif; color: var(--fg); display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
      @media (prefers-color-scheme: dark) { .root { --bg: #1c1b22; --fg: #f0f0f4; --muted: #a8a8b3; --line: #3b3a45; --panel: #2a2933; --accent: #6c9be0; --accent-fg: #101018; --ok: #5cc08a; --bad: #ee7a6c; } }
      #toggle { font: inherit; font-weight: 600; padding: 6px 12px; border: 1px solid var(--accent); border-radius: 16px; background: var(--accent); color: var(--accent-fg); cursor: pointer; box-shadow: 0 2px 8px #0004; display: flex; gap: 6px; align-items: center; }
      #panel { width: 440px; max-width: calc(100vw - 32px); max-height: calc(100vh - 90px); display: flex; flex-direction: column; overflow: hidden; padding: 12px 16px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 4px 16px #0005; }
      #main { display: flex; flex-direction: column; min-height: 0; }
      #status { display: flex; gap: 6px; align-items: flex-start; min-height: 4.5em; margin: 8px 0 4px; line-height: 1.5; overflow-wrap: anywhere; } /* room for three lines, so what is below does not move */
      #status .state { margin-top: .3em; flex: none; }
      #groups { display: block; overflow-y: auto; min-height: 60px; max-height: min(50vh, 420px); }
      header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      h1 { font-size: 15px; margin: 0; }
      h2 { font-size: 13px; margin: 0; }
      button { font: inherit; padding: 4px 10px; border: 1px solid var(--line); border-radius: 4px; background: var(--panel); color: var(--fg); cursor: pointer; }
      button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
      button:disabled { opacity: .5; cursor: default; }
      button.link { border: 0; background: none; color: var(--muted); text-decoration: underline; padding: 0; }
      p { margin: 8px 0; }
      .muted { color: var(--muted); }
      .error { color: var(--bad); }
      .group { border: 1px solid var(--line); border-radius: 6px; margin: 8px 0; background: var(--panel); }
      .group > div { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; gap: 8px; }
      ul { list-style: none; margin: 0; padding: 0 10px 8px; }
      li { display: flex; gap: 6px; align-items: baseline; padding: 1px 0; }
      li .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      li .kind { color: var(--muted); font-size: 11px; }
      .state { width: 1.2em; text-align: center; font-weight: bold; }
      .state.done { color: var(--ok); }
      .state.own { color: var(--muted); }
      .state.waiting { color: var(--muted); }
      .state.error { color: var(--bad); }
      .state.busy { display: inline-block; width: .9em; height: .9em; border: 2px solid #8884; border-top-color: var(--accent); border-radius: 50%; animation: spin .8s linear infinite; }
      #toggle .state.busy { width: .9em; height: .9em; border-color: color-mix(in srgb, var(--accent-fg) 35%, transparent); border-top-color: var(--accent-fg); }
      @keyframes spin { to { transform: rotate(360deg); } }
      #slot { display: grid; justify-items: end; } /* the fly-in and the panel share one place: whichever is shown starts at the same height */
      #slot > * { grid-area: 1 / 1; }
      #toast { max-width: 340px; display: flex; gap: 8px; align-items: center; padding: 6px 12px; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 4px 16px #0004;
        opacity: 0; visibility: hidden; transform: translateY(-8px); transition: opacity .2s, transform .2s, visibility 0s .2s; pointer-events: none; }
      #toast.instant { transition: none; } /* gone at once when the panel takes its place */
      #toast.show { opacity: 1; visibility: visible; transform: none; transition-delay: 0s; }
      #toastText { overflow-wrap: anywhere; }
      footer { flex-shrink: 0; margin-top: 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
      select, input { font: inherit; }
      input[type=number] { width: 4em; }
      footer label { white-space: nowrap; }
      .choices { display: flex; gap: 8px; }
      [hidden] { display: none !important; }
    </style>
    <div class="root">
      <button id="toggle" title="ATN Review Collector"><span id="label">ATN Review Collector</span><span id="busy" class="state busy" hidden></span></button>
      <div id="slot">
      <div id="toast" role="status"><span class="state busy"></span><span id="toastText"></span></div>
      <div id="panel" hidden>
        <section id="welcome" hidden>
          <h1>Welcome</h1>
          <p>This add-on collects what a review needs (the XPI, the source archive, the privacy policy and the listing in all languages) of the add-ons in one review queue, and offers it as a zip per waiting time.</p>
          <p><strong>Which queue do you work on?</strong> You can change it later at the bottom of this panel. Nothing that was collected is deleted when you switch, the other queue is only not read and not shown.</p>
          <p class="choices"><button class="primary" data-queue="new">New add-ons</button> <button class="primary" data-queue="updates">Updates</button> <button class="primary" data-queue="auto_approved">Auto approved</button></p>
        </section>
        <section id="main" hidden>
          <header>
            <h1>ATN Review Collector</h1>
            <button id="refresh" title="Read the queues now">Refresh</button>
          </header>
          <p id="status" class="muted"><span id="statusBusy" class="state busy" hidden></span> <span id="statusText"></span></p>
          <p id="error" class="error" hidden></p>
          <main id="groups"></main>
          <footer>
            <label>Queue: <select id="queue"><option value="new">New add-ons</option><option value="updates">Updates</option><option value="auto_approved">Auto approved</option></select></label>
            <label id="daysLabel" title="Add-ons that sit fewer days in the queue are not shown and not downloaded">Min. days: <input id="minDays" type="number" min="0" max="365" value="3"></label>
            <label id="severityLabel" title="Add-ons with a lower severity (the colour of the weight in the queue) are not shown and not downloaded" hidden>Min. severity: <select id="minSeverity"><option value="highest">Highest</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label>
            <button id="wipe" class="link">Delete all collected data</button>
          </footer>
        </section>
      </div>
      </div>
    </div>`;
  // parsed as a document and taken over, so no string is assigned to innerHTML
  shadow.append(...[...new DOMParser().parseFromString(template, "text/html").querySelectorAll("head > style, body > *")].map((n) => document.importNode(n, true)));

  const $ = (id) => shadow.getElementById(id);
  const send = (msg) => browser.runtime.sendMessage(msg);
  let opened = false;
  let decided = false; // the panel opens by itself once, when no queue is chosen yet

  const ago = (ms) => {
    const min = Math.round(ms / 60e3);
    return min < 1 ? "just now" : min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ${min % 60} min ago`;
  };
  const SEVERITIES = ["highest", "high", "medium", "low"];
  const dayLabel = (d) => (d === 0 ? "Less than a day" : d === 1 ? "1 day" : `${d} days`);
  const groupLabel = (g) => (SEVERITIES.includes(g) ? `${g[0].toUpperCase()}${g.slice(1)} severity` : dayLabel(g));
  const QUEUE_LABEL = { new: "new queue", updates: "update queue", auto_approved: "auto approved queue" };

  function stateEl(item) {
    const el = document.createElement("span");
    el.className = "state";
    if (item.state === "done") {
      el.classList.add("done");
      el.textContent = "✓";
    } else if (item.state === "downloading") {
      el.classList.add("busy");
      el.title = `${item.done}/${item.total}`;
    } else if (item.state === "own") {
      el.classList.add("own");
      el.textContent = "–";
      el.title = `Not collected: ${item.error}`;
    } else if (item.state === "error") {
      el.classList.add("error");
      el.textContent = "✗";
      el.title = `Failed: ${item.error}`;
    } else {
      el.classList.add("waiting");
      el.textContent = "⏳";
      el.title = "Waiting to be downloaded";
    }
    return el;
  }

  let working = ""; // what is being done now, "" if nothing
  // the fly-in below the button says it while the panel is closed; with the panel open its status line says it
  function showToast() {
    $("toast").classList.toggle("instant", opened); // no fade-out when the panel opens, it must not overlap it
    $("toast").classList.toggle("show", !!working && !opened);
  }

  function setOpen(value) {
    opened = value;
    $("panel").hidden = !opened;
    showToast();
    try {
      sessionStorage.setItem("atnCollectorOpen", opened ? "1" : "0"); // the page is reloaded after a refresh of the queue: the panel stays open then
    } catch (e) {
      // not available: the panel starts closed
    }
  }

  function render(o) {
    $("welcome").hidden = !!o.queue;
    $("main").hidden = !o.queue;
    $("busy").hidden = !(o.working || o.refreshing);
    const doing = o.pausedUntil ? `Paused until ${new Date(o.pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: the site asked to slow down` : o.refreshing || o.working ? o.current || (o.refreshing ? "Reading the review queue" : "Working…") : "";
    if (doing) {
      $("toastText").textContent = doing;
    }
    working = doing;
    showToast();
    $("label").textContent = o.queue ? `ATN Review Collector (${QUEUE_LABEL[o.queue]})` : "ATN Review Collector";
    if (!decided) {
      decided = true;
      if (!o.queue) {
        setOpen(true);
      }
    }
    if (!o.queue) {
      return;
    }
    $("queue").value = o.queue;
    const parts = [o.lastRefresh ? `Queue read ${ago(o.now - o.lastRefresh)}` : "Queue not read yet"];
    if (o.pausedUntil) {
      parts.push(`paused until ${new Date(o.pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (the site asked to slow down)`);
    } else if (o.refreshing || o.working) {
      parts.push(o.current || (o.refreshing ? "Reading the review queue" : "Working…"));
    }
    $("statusText").textContent = parts.join(" · ");
    $("statusBusy").hidden = !(o.working || o.refreshing) || !!o.pausedUntil;
    $("error").hidden = !o.error;
    $("error").textContent = o.error;
    $("refresh").disabled = o.refreshing;

    const groups = new Map();
    const risk = o.queue === "auto_approved";
    $("daysLabel").hidden = risk;
    $("severityLabel").hidden = !risk;
    for (const item of o.items.filter((i) => i.visible)) {
      groups.set(item.group, [...(groups.get(item.group) || []), item]);
    }
    const root = $("groups");
    const scrolled = root.scrollTop;
    root.replaceChildren();
    // days: the longest waiting first; severity: the most severe first
    for (const group of [...groups.keys()].sort((a, b) => (risk ? SEVERITIES.indexOf(a) - SEVERITIES.indexOf(b) : b - a))) {
      const items = groups.get(group).sort((a, b) => (risk ? (b.weight || 0) - (a.weight || 0) : a.submittedAt - b.submittedAt) || a.name.localeCompare(b.name)); // the order of the queue page: oldest (heaviest) first
      const ready = items.filter((i) => i.state === "done").length;
      const box = document.createElement("section");
      box.className = "group";
      const head = document.createElement("div");
      const title = document.createElement("h2");
      title.textContent = `${groupLabel(group)} · ${items.length} add-on${items.length === 1 ? "" : "s"} (${ready} ready)`;
      const button = document.createElement("button");
      button.className = "primary";
      button.textContent = "Download zip";
      button.disabled = !items.some((i) => i.done > 0 || i.state === "done");
      button.addEventListener("click", async () => {
        button.disabled = true;
        const res = await send({ cmd: "download", group });
        $("error").hidden = res.ok;
        $("error").textContent = res.ok ? "" : res.error;
        button.disabled = false;
      });
      head.append(title, button);
      const list = document.createElement("ul");
      for (const item of items) {
        const li = document.createElement("li");
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = `${item.name} ${item.version}`;
        name.title = item.slug;
        const kind = document.createElement("span");
        kind.className = "kind";
        kind.textContent = item.kind === "auto_approved" ? String(item.weight ?? "") : item.kind === "new" ? "new" : "update";
        li.append(stateEl(item), name, kind);
        list.append(li);
      }
      box.append(head, list);
      root.append(box);
    }
    root.scrollTop = scrolled; // a new rendering does not scroll the list back to the top
    if (!groups.size) {
      root.textContent = o.lastRefresh ? (risk ? `No add-on has the severity ${o.minSeverity} or higher.` : `No add-on sits ${o.minDays} or more days in the queue.`) : "";
    }
    if (shadow.activeElement !== $("minDays")) {
      $("minDays").value = o.minDays;
    }
    if (shadow.activeElement !== $("minSeverity")) {
      $("minSeverity").value = o.minSeverity;
    }
  }

  async function load() {
    try {
      render(await send({ cmd: "overview" }));
    } catch (e) {
      $("error").hidden = false;
      $("error").textContent = e.message;
    }
  }

  $("toggle").addEventListener("click", () => {
    setOpen(!opened);
    if (opened) {
      load();
    }
  });
  $("refresh").addEventListener("click", async () => {
    await send({ cmd: "refresh" });
    load();
  });
  async function choose(queue) {
    await send({ cmd: "setQueue", queue });
    load();
  }
  $("queue").addEventListener("change", () => choose($("queue").value));
  for (const b of shadow.querySelectorAll("#welcome [data-queue]")) {
    b.addEventListener("click", () => choose(b.dataset.queue));
  }
  $("minDays").addEventListener("change", async () => {
    const days = Number($("minDays").value);
    if (Number.isInteger(days) && days >= 0 && days <= 365) {
      await send({ cmd: "setMinDays", days });
      load();
    }
  });
  $("minSeverity").addEventListener("change", async () => {
    await send({ cmd: "setMinSeverity", severity: $("minSeverity").value });
    load();
  });
  $("wipe").addEventListener("click", async () => {
    if (confirm("Delete everything that was downloaded?")) {
      await send({ cmd: "wipe" });
      load();
    }
  });
  browser.runtime.onMessage.addListener((msg) => {
    if (msg && msg.event === "changed") {
      load();
    }
  });
  document.documentElement.append(host);
  try {
    if (sessionStorage.getItem("atnCollectorOpen") === "1") {
      decided = true;
      setOpen(true);
    }
  } catch (e) {
    // not available
  }
  load();
  setInterval(() => opened && load(), 30e3); // the "ago" text
})();
