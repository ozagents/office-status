"use strict";

/*
 * Renders status.json (contract: office-status/status.v1, owned by justice-league).
 * Everything in the data is untrusted text: build nodes with el() / svg(), never innerHTML.
 */
(function () {
  const SCHEMA = "office-status/status.v1";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const RANK = { read: 1, append: 2, write: 3 };
  const MODES = { read_only: "Read only", repo_write: "Repo write", external_draft: "External draft" };
  const PERSON_COLOURS = 8; // Later people share one neutral colour instead of reusing a hue.
  const DAY = 86400000;

  // ---------- Small helpers ----------

  function setAttributes(node, attributes) {
    for (const [name, value] of Object.entries(attributes || {})) {
      if (value !== null && value !== undefined) node.setAttribute(name, value);
    }
    return node;
  }

  function el(tag, attributes, ...children) {
    const node = setAttributes(document.createElement(tag), attributes);
    node.append(...children.filter((child) => child !== null && child !== undefined));
    return node;
  }

  function svg(tag, attributes, ...children) {
    const node = setAttributes(document.createElementNS(SVG_NS, tag), attributes);
    node.append(...children);
    return node;
  }

  const byId = (id) => document.getElementById(id);
  const list = (value) => (Array.isArray(value) ? value : []);
  const key = (...parts) => JSON.stringify(parts);
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  function humanize(id) {
    const text = String(id || "unknown").replace(/[_-]+/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  const modeName = (mode) => MODES[mode] || humanize(mode);

  /** The apps a web/unattended map grants, as [appId, level], without "none". */
  function levels(map) {
    return Object.entries(map || {}).filter(([, level]) => level && level !== "none");
  }

  // ---------- Dates ----------

  function parseDate(value) {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  }

  function daysSince(date) {
    const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return Math.max(0, Math.round((midnight(new Date()) - midnight(date)) / DAY));
  }

  function ageText(date) {
    const days = daysSince(date);
    if (days === 0) return "today";
    if (days < 60) return plural(days, "day");
    if (days < 730) return plural(Math.floor(days / 30.44), "month");
    return plural(Math.floor(days / 365.25), "year");
  }

  function agoText(date) {
    const age = ageText(date);
    return age === "today" ? age : `${age} ago`;
  }

  function timeNode(date, text) {
    return el("time", { datetime: date.toISOString(), title: date.toUTCString() }, text);
  }

  const formatDate = (date) => date.toLocaleDateString("en", { dateStyle: "medium" });
  const formatDateTime = (date) =>
    date.toLocaleString("en", {
      year: "numeric", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit", timeZoneName: "short",
    });

  // ---------- Model ----------

  function buildModel(data) {
    const repos = list(data.repos);
    const agents = list(data.agents);

    const people = list(data.people).map((person, index) => {
      const grants = new Map(); // agent id -> { sides, web }, merged over the person's sides
      for (const access of list(person.access)) {
        if (!grants.has(access.agent)) grants.set(access.agent, { sides: [], web: new Map() });
        const grant = grants.get(access.agent);
        if (access.side) grant.sides.push(access.side_name || access.side);
        for (const [app, level] of levels(access.web)) {
          const current = grant.web.get(app);
          if (!current || (RANK[level] || 0) > (RANK[current] || 0)) grant.web.set(app, level);
        }
      }
      const colour = index < PERSON_COLOURS ? `c${index + 1}` : "c-more";
      return { ...person, name: person.name || humanize(person.id), colour, grants };
    });

    // An app that is granted but missing from google_apps is added, so no access is hidden.
    const apps = list(data.google_apps).map((app) => ({ id: app.id, name: app.name || humanize(app.id) }));
    const granted = [...agents, ...people.flatMap((person) => list(person.access))];
    for (const source of granted) {
      for (const [id] of [...levels(source.web), ...levels(source.unattended)]) {
        if (!apps.some((app) => app.id === id)) apps.push({ id, name: humanize(id) });
      }
    }

    const edges = [];
    for (const person of people) {
      edges.push({ kind: "person-hub", person: person.id, colour: person.colour });
      for (const agent of agents) {
        const grant = person.grants.get(agent.id);
        if (!grant) continue;
        const base = { person: person.id, agent: agent.id, colour: person.colour, off: agent.enabled === false };
        edges.push({ ...base, kind: "hub-agent" });
        for (const app of apps) {
          if (grant.web.has(app.id)) {
            edges.push({ ...base, kind: "agent-app", app: app.id, level: grant.web.get(app.id) });
          }
        }
      }
    }
    for (const agent of agents) {
      for (const [app, level] of levels(agent.unattended)) {
        edges.push({ kind: "unattended", agent: agent.id, app, level, off: agent.enabled === false });
      }
    }

    return {
      repos, agents, people, apps, edges,
      orchestrator: repos.find((repo) => repo.role === "orchestrator") || null,
      appName: (id) => (apps.find((app) => app.id === id) || { name: humanize(id) }).name,
      agentName: (id) => (agents.find((agent) => agent.id === id) || { name: humanize(id) }).name,
    };
  }

  function repoOfAgent(model, agent) {
    return model.repos.find((repo) => repo.repository === agent.repository)
      || model.repos.find((repo) => repo.agent && repo.agent === agent.id)
      || null;
  }

  const isBug = (issue) => list(issue.labels).some((label) => String(label).toLowerCase() === "bug");

  function issueCountText(repo) {
    if (!repo || repo.error) return "Unknown";
    const issues = list(repo.issues);
    if (issues.length === 0) return "0";
    const bugs = issues.filter(isBug).length;
    return `${issues.length} (${bugs === 0 ? "no bugs" : plural(bugs, "bug")})`;
  }

  // ---------- Header, messages, footer ----------

  function showMessage(text, isError) {
    const node = byId("message");
    node.textContent = text;
    node.classList.toggle("error", Boolean(isError));
    node.hidden = false;
  }

  function renderHeader(data) {
    const items = [];
    const updated = parseDate(data.generated_at);
    items.push(["Updated", updated ? [timeNode(updated, formatDateTime(updated))] : ["unknown"]]);

    const policy = data.policy || {};
    const deployed = parseDate(policy.deployed_at);
    const value = [policy.deployed_sha ? el("code", {}, String(policy.deployed_sha).slice(0, 7)) : "unknown"];
    if (deployed) value.push(", ", timeNode(deployed, formatDate(deployed)));
    items.push(["Deployed policy", value]);

    byId("meta").replaceChildren(
      ...items.map(([term, detail]) => el("div", {}, el("dt", {}, term), el("dd", {}, ...detail))));
    byId("meta").hidden = false;

    byId("pending").textContent =
      "The policy on main differs from what is deployed; this page shows the deployed version.";
    byId("pending").hidden = policy.pending !== true;
  }

  function renderNotes(data) {
    const notes = [...list(data.notes), "Titles of issues labelled bug are not shown."];
    byId("notes").replaceChildren(
      el("h2", {}, "Notes"), el("ul", {}, ...notes.map((note) => el("li", {}, String(note)))));
    byId("notes").hidden = false;
  }

  // ---------- Architecture ----------

  function lineSample(className) {
    return svg("svg", { class: "sample", width: 32, height: 10, "aria-hidden": "true" },
      svg("path", { class: `edge ${className}`, d: "M2 5H30" }));
  }

  function renderLegend(model) {
    const item = (className, text) => el("li", {}, lineSample(className), text);
    const named = model.people.slice(0, PERSON_COLOURS);
    const people = named.map((person) => item(person.colour, person.name));
    const more = model.people.length - named.length;
    if (more > 0) people.push(item("c-more", `${more} more, select one to tell them apart`));
    byId("legend").replaceChildren(
      el("div", {}, el("h3", {}, "Line colour"), el("ul", {}, ...people)),
      el("div", {}, el("h3", {}, "Lines to apps"), el("ul", {},
        item("ink write", "write"),
        item("ink read", "read"),
        item("unattended", "unattended runs"))));
  }

  const fact = (term, detail) => el("div", {}, el("dt", {}, term), el("dd", {}, detail));
  const dot = (colour) => el("span", { class: `dot ${colour}`, "aria-hidden": "true" });

  function renderArchitecture(model) {
    const cards = new Map(); // node key -> card element
    const rows = new Map();  // key(card type, card id, person id or null) -> row element

    /** A card that can be hovered or focused to trace its paths. */
    function nodeCard(type, id, name, className, ...content) {
      const nodeKey = key(type, id);
      const headingId = `node-${cards.size}`;
      const heading = el("h4", { id: headingId }, name);
      const card = el("div", {
        class: `card ${className}`, tabindex: type === "hub" ? null : 0,
        role: "group", "aria-labelledby": headingId,
      }, heading, ...content);
      cards.set(nodeKey, { type, id, card, heading });
      return card;
    }

    function personRow(type, id, person, detail, hiddenDetail) {
      const row = el("li", {}, dot(person ? person.colour : "unattended"),
        el("span", { class: "who" }, person ? person.name : "Unattended runs"),
        detail ? el("span", { class: "detail" }, detail) : null,
        hiddenDetail ? el("span", { class: "visually-hidden" }, hiddenDetail) : null);
      rows.set(key(type, id, person ? person.id : null), row);
      return row;
    }

    const describe = (entries) =>
      entries.length ? entries.map(([app, level]) => `${model.appName(app)} ${level}`).join(", ") : "no Google apps";

    // People
    const peopleCards = model.people.map((person) => {
      const uses = model.agents.filter((agent) => person.grants.has(agent.id)).map((agent) => agent.name);
      const card = nodeCard("person", person.id, person.name, "person",
        el("dl", { class: "facts" },
          fact("Principal", String(person.principal || "unknown")),
          fact("Highest mode", modeName(person.max_mode))),
        el("p", { class: "visually-hidden" }, `Can use: ${uses.join(", ") || "no agents"}.`));
      cards.get(key("person", person.id)).heading.prepend(dot(person.colour));
      return card;
    });

    // Orchestrator
    const hub = model.orchestrator;
    const hubCard = nodeCard("hub", "hub", hub ? hub.name : "Justice League", "hub",
      hub ? el("p", { class: "repo-name" }, hub.repository) : null,
      el("p", {}, "Every request goes through here, and the access policy is enforced here."),
      el("dl", { class: "facts" }, fact("Open issues", issueCountText(hub))));

    // Agents
    const agentCards = model.agents.map((agent) => {
      const off = agent.enabled === false;
      const files = { write: "Yes", read: "No, read only" }[agent.issues] || "No";
      const users = model.people.filter((person) => person.grants.has(agent.id)).map((person) => {
        const grant = person.grants.get(agent.id);
        const sides = grant.sides.length
          ? `${grant.sides.length === 1 ? "side" : "sides"}: ${grant.sides.join(", ")}` : null;
        return personRow("agent", agent.id, person, sides, ` (${describe([...grant.web])})`);
      });
      const unattended = levels(agent.unattended);
      if (unattended.length) users.push(personRow("agent", agent.id, null, null, ` (${describe(unattended)})`));
      const card = nodeCard("agent", agent.id, agent.name || humanize(agent.id), `agent${off ? " off" : ""}`,
        el("p", { class: `state ${off ? "is-off" : "is-on"}` }, off ? "Off" : "On"),
        el("p", { class: "repo-name" }, String(agent.repository || "")),
        el("dl", { class: "facts" },
          fact("Highest mode", modeName(agent.max_mode)),
          fact("Open issues", issueCountText(repoOfAgent(model, agent))),
          fact("Web can file issues", files)),
        users.length ? el("ul", { class: "rows" }, ...users) : el("p", { class: "empty" }, "No one has access"));
      return card;
    });

    // Apps
    const appCards = model.apps.map((app) => {
      const incoming = model.edges.filter((edge) => edge.app === app.id);
      const highest = (edges) =>
        edges.map((edge) => edge.level).sort((a, b) => (RANK[b] || 0) - (RANK[a] || 0))[0];
      const users = model.people
        .map((person) => [person, incoming.filter((edge) => edge.person === person.id)])
        .filter(([, edges]) => edges.length)
        .map(([person, edges]) => personRow("app", app.id, person, highest(edges)));
      const unattended = incoming.filter((edge) => edge.kind === "unattended");
      if (unattended.length) users.push(personRow("app", app.id, null, highest(unattended)));
      return nodeCard("app", app.id, app.name, `app${users.length ? "" : " unused"}`,
        users.length ? el("ul", { class: "rows" }, ...users) : el("p", { class: "empty" }, "Not used"));
    });

    const column = (className, title, note, content) =>
      el("section", { class: `column ${className}` },
        el("header", {}, el("h3", {}, title), el("p", {}, note)),
        el("div", { class: "stack" }, ...content));

    // Connections
    const reach = model.people.map((person) => {
      const parts = model.agents.filter((agent) => person.grants.has(agent.id))
        .map((agent) => `${agent.name} (${describe([...person.grants.get(agent.id).web])})`);
      return `${person.name} can use ${parts.join("; ") || "no agents"}.`;
    });
    const edgeLayer = svg("g", {});
    const portLayer = svg("g", {});
    const overlay = svg("svg", { class: "edges", role: "img", "aria-labelledby": "edges-title", "aria-describedby": "edges-desc" },
      svg("title", { id: "edges-title" }, "Connections between people, the orchestrator, agents and Google apps"),
      svg("desc", { id: "edges-desc" }, reach.join(" ")),
      edgeLayer, portLayer);

    const diagram = el("div", { class: "diagram" },
      column("people", "People", "Who sends requests", peopleCards),
      column("hubs", "Orchestrator", "Checks every request", [hubCard]),
      column("agents", "Agent repos", "Do the work, one repository each", agentCards),
      column("apps", "Google Workspace apps", "Highest level per person", appCards),
      overlay);
    byId("architecture").replaceChildren(diagram);

    const ports = new Map();
    function port(portKey, colour) {
      if (!ports.has(portKey)) {
        const node = svg("circle", { class: `port ${colour}`, r: 4 });
        portLayer.append(node);
        ports.set(portKey, { node });
      }
      return ports.get(portKey);
    }

    const lines = model.edges.map((edge) => {
      const unattended = edge.kind === "unattended";
      const colour = unattended ? "unattended" : edge.colour;
      const style = edge.kind === "agent-app" ? (edge.level === "write" ? "write" : "read") : "";
      const node = svg("path", { class: `edge ${colour} ${style}${edge.off ? " off" : ""}` });
      edgeLayer.append(node);
      const who = edge.person === undefined ? null : edge.person;
      const ends = {
        "person-hub": [["person", who, "right"], ["hub", who, "left"]],
        "hub-agent": [["hub", who, "right"], ["agent", edge.agent, "left", who]],
        "agent-app": [["agent", edge.agent, "right", who], ["app", edge.app, "left", who]],
        "unattended": [["agent", edge.agent, "right", null], ["app", edge.app, "left", null]],
      }[edge.kind];
      return { edge, node, ends: ends.map((end) => ({ end, port: port(key(...end), colour) })) };
    });

    function position([type, id, side, who], box) {
      const isHub = type === "hub";
      const card = cards.get(isHub ? key("hub", "hub") : key(type, id)).card.getBoundingClientRect();
      const x = (side === "left" ? card.left : card.right) - box.left;
      if (isHub) {
        const index = model.people.findIndex((person) => person.id === id);
        const step = Math.min(18, (card.height - 24) / Math.max(1, model.people.length));
        return { x, y: card.top + card.height / 2 - box.top + (index - (model.people.length - 1) / 2) * step };
      }
      const row = who === undefined ? null : rows.get(key(type, id, who));
      const anchor = row ? row.getBoundingClientRect() : card;
      return { x, y: anchor.top + anchor.height / 2 - box.top };
    }

    function layout() {
      const box = overlay.getBoundingClientRect();
      for (const line of lines) {
        const [from, to] = line.ends.map(({ end, port: endPort }) => {
          const at = position(end, box);
          setAttributes(endPort.node, { cx: at.x.toFixed(1), cy: at.y.toFixed(1) });
          return at;
        });
        const bend = (to.x - from.x) / 2;
        line.node.setAttribute("d",
          `M${from.x.toFixed(1)} ${from.y.toFixed(1)}`
          + `C${(from.x + bend).toFixed(1)} ${from.y.toFixed(1)}`
          + ` ${(to.x - bend).toFixed(1)} ${to.y.toFixed(1)}`
          + ` ${to.x.toFixed(1)} ${to.y.toFixed(1)}`);
      }
    }

    const observer = new ResizeObserver(layout);
    observer.observe(diagram);
    for (const { card } of cards.values()) observer.observe(card);

    // Tracing: everything on a path through the chosen card stays, the rest fades.
    function trace(node) {
      const lit = new Set();
      if (node) {
        for (const line of lines) if (line.edge[node.type] === node.id) lit.add(line);
        const addUpstream = (from, to, same) => {
          for (const line of [...lit].filter(({ edge }) => edge.kind === from)) {
            for (const other of lines) {
              if (other.edge.kind === to && same(line.edge, other.edge)) lit.add(other);
            }
          }
        };
        addUpstream("agent-app", "hub-agent", (a, b) => a.person === b.person && a.agent === b.agent);
        addUpstream("hub-agent", "person-hub", (a, b) => a.person === b.person);
      }

      const litCards = new Set(node ? [key(node.type, node.id)] : []);
      const litRows = new Set();
      const litPorts = new Set();
      for (const { edge, ends } of lit) {
        for (const { end: [type, id, , who], port: endPort } of ends) {
          litPorts.add(endPort);
          litCards.add(type === "hub" ? key("hub", "hub") : key(type, id));
          if (type === "agent" || type === "app") litRows.add(key(type, id, who));
        }
        if (edge.kind === "unattended") litCards.add(key("agent", edge.agent));
      }

      diagram.classList.toggle("tracing", Boolean(node));
      for (const line of lines) line.node.classList.toggle("lit", lit.has(line));
      for (const endPort of ports.values()) endPort.node.classList.toggle("lit", litPorts.has(endPort));
      for (const [cardKey, { card }] of cards) card.classList.toggle("lit", litCards.has(cardKey));
      for (const [rowKey, row] of rows) row.classList.toggle("lit", litRows.has(rowKey));
    }

    let hovered = null;
    let focused = null;
    const update = () => trace(hovered || focused);
    for (const node of cards.values()) {
      if (node.type === "hub") continue;
      node.card.addEventListener("pointerenter", (event) => {
        if (event.pointerType === "mouse") { hovered = node; update(); }
      });
      node.card.addEventListener("pointerleave", () => { hovered = null; update(); });
      node.card.addEventListener("click", () => node.card.focus()); // Taps do not focus in every browser.
      node.card.addEventListener("focus", () => { focused = node; update(); });
      node.card.addEventListener("blur", () => { focused = null; update(); });
      node.card.addEventListener("keydown", (event) => { if (event.key === "Escape") node.card.blur(); });
    }
  }

  // ---------- Open issues ----------

  function issueLink(issue) {
    const text = `#${issue.number}`;
    let url = null;
    try { url = new URL(issue.url); } catch { /* shown without a link */ }
    return url && url.protocol === "https:"
      ? el("a", { class: "number", href: url.href, rel: "noreferrer" }, text)
      : el("span", { class: "number" }, text);
  }

  function renderIssue(issue) {
    const created = parseDate(issue.created_at);
    const hidden = issue.title === null || issue.title === undefined;
    return el("li", {},
      issueLink(issue),
      el("span", { class: hidden ? "title private" : "title" }, hidden ? "title not public" : String(issue.title)),
      el("span", { class: "chips" }, ...list(issue.labels).map((label) => el("span", { class: "chip" }, String(label)))),
      el("span", { class: "age" }, created ? timeNode(created, ageText(created)) : "age unknown"));
  }

  function renderRepo(repo) {
    const issues = list(repo.issues);
    const pushed = parseDate(repo.pushed_at);
    const name = el("div", { class: "repo-title" },
      el("h3", {}, repo.name || repo.repository), el("span", { class: "repo-name" }, String(repo.repository || "")));

    if (repo.error) {
      return el("div", { class: "repo" }, el("div", { class: "repo-summary" }, name,
        el("p", { class: "repo-error" }, `Could not be read: ${repo.error}`)));
    }

    const counts = new Map();
    for (const issue of issues) {
      const labels = list(issue.labels);
      for (const label of labels.length ? labels : ["no label"]) {
        counts.set(String(label), (counts.get(String(label)) || 0) + 1);
      }
    }
    const chips = [...counts].sort((a, b) => b[1] - a[1])
      .map(([label, count]) => el("span", { class: "chip" }, `${label} `, el("b", {}, String(count))));
    const summary = [
      name,
      el("span", { class: "open-count" }, el("b", {}, String(issues.length)), " open"),
      el("span", { class: "chips" }, ...chips),
      el("span", { class: "pushed" }, "Last push: ", pushed ? timeNode(pushed, agoText(pushed)) : "unknown"),
    ];
    if (issues.length === 0) return el("div", { class: "repo" }, el("div", { class: "repo-summary" }, ...summary));
    return el("details", { class: "repo" },
      el("summary", { class: "repo-summary" }, ...summary),
      el("ul", { class: "issue-list" }, ...issues.map(renderIssue)));
  }

  function renderIssues(model) {
    byId("issues").replaceChildren(...(model.repos.length
      ? model.repos.map(renderRepo) : [el("p", { class: "empty" }, "No repositories in the data.")]));
  }

  // ---------- Access details ----------

  const levelCell = (level) => {
    const value = level || "none";
    return el("td", { class: `level-${value === "write" || value === "none" ? value : "read"}` }, value);
  };

  function unattendedCell(model, map) {
    const entries = levels(map);
    return entries.length
      ? el("td", {}, entries.map(([app, level]) => `${model.appName(app)} ${level}`).join(", "))
      : levelCell("none");
  }

  function table(caption, headRows, bodyRows) {
    return el("div", { class: "table-scroll", role: "region", "aria-label": caption, tabindex: 0 },
      el("table", {}, el("caption", {}, caption), el("thead", {}, ...headRows), el("tbody", {}, ...bodyRows)));
  }

  function renderAccess(model) {
    const th = (text, extra) => el("th", { scope: "col", ...extra }, text);
    const rowHead = (text) => el("th", { scope: "row" }, text);

    /** Two header rows: plain columns span both, the apps sit under "Web sessions". */
    const appHead = (before, after) => [
      el("tr", {},
        ...before.map((text) => th(text, { rowspan: 2 })),
        model.apps.length ? th("Web sessions", { colspan: model.apps.length, scope: "colgroup", class: "group" }) : null,
        ...after.map((text) => th(text, { rowspan: 2 }))),
      el("tr", {}, ...model.apps.map((app) => th(app.name))),
    ];
    const webCells = (map) => model.apps.map((app) => levelCell((map || {})[app.id]));

    byId("access").replaceChildren(
      table("People", [el("tr", {}, th("Person"), th("Principal"), th("Highest mode"), th("May do"))],
        model.people.map((person) => el("tr", {},
          rowHead(person.name),
          el("td", {}, String(person.principal || "unknown")),
          el("td", {}, modeName(person.max_mode)),
          el("td", {}, list(person.scopes).join(", ") || "none")))),
      table("Per person, agent and side", appHead(["Person", "Agent", "Side"], ["Unattended runs", "Issues"]),
        model.people.flatMap((person) => list(person.access).map((access) => el("tr", {},
          rowHead(person.name),
          el("td", {}, model.agentName(access.agent)),
          el("td", {}, access.side ? access.side_name || access.side : "no sides"),
          ...webCells(access.web),
          unattendedCell(model, access.unattended),
          levelCell(access.issues))))),
      table("Per agent", appHead(["Agent", "State", "Highest mode"], ["Unattended runs", "Issues"]),
        model.agents.map((agent) => el("tr", {},
          rowHead(agent.name || humanize(agent.id)),
          el("td", {}, agent.enabled === false ? "Off" : "On"),
          el("td", {}, modeName(agent.max_mode)),
          ...webCells(agent.web),
          unattendedCell(model, agent.unattended),
          levelCell(agent.issues)))));
  }

  // ---------- Start ----------

  async function load() {
    const response = await fetch("status.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    return response.json();
  }

  async function start() {
    showMessage("Loading the status data.");

    let data;
    try {
      data = await load();
    } catch (error) {
      console.error(error);
      const reason = error instanceof SyntaxError ? "the file is not valid JSON" : error.message;
      showMessage(`The status data could not be loaded (${reason}). Try again later.`, true);
      return;
    }
    if (!data || data.schema !== SCHEMA) {
      const found = data && data.schema ? `"${data.schema}"` : "no schema";
      showMessage(`This page cannot read the status data: it expects "${SCHEMA}" but found ${found}.`, true);
      return;
    }

    try {
      const model = buildModel(data);
      byId("content").hidden = false; // Shown first, so the diagram can be measured.
      renderHeader(data);
      renderLegend(model);
      renderArchitecture(model);
      renderIssues(model);
      renderAccess(model);
      renderNotes(data);
      byId("message").hidden = true;
    } catch (error) {
      console.error(error);
      byId("content").hidden = true;
      showMessage("The status data was loaded but could not be shown. Its contents may not match the contract.", true);
    }
  }

  start();
})();
