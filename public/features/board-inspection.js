import { el } from "../core/dom.js";
import { SCENE_TARGET } from "../lib/board/scene.js";
import { plural } from "../lib/values.js";
import { stageLabel } from "./board-layers.js";

const inspectionKey = (kind, label) => `${kind}:${label}`;

export function createBoardInspection(root, select) {
  const roster = el("div", "board-disclosures");
  const backlog = el("div", "board-disclosures");
  const legends = el("p", "board-legend-status");
  root.append(roster, backlog);
  const groups = new Map();

  function drawGroup(key, label, description, members) {
    let group = groups.get(key);
    if (!group) {
      const details = el("details", "board-inspection-item");
      const summary = el("summary");
      const status = el("p", "board-inspection-status");
      const rows = el("ul", "board-inspection-members");
      details.append(summary, status, rows);
      group = { details, summary, status, rows, nodes: new Map() };
      groups.set(key, group);
    }
    if (group.summary.textContent !== label) group.summary.textContent = label;
    if (group.status.textContent !== description) group.status.textContent = description;
    group.status.hidden = !description;
    const live = new Set(members.map((member) => member.key));
    for (const [id, item] of group.nodes) {
      if (live.has(id)) continue;
      if (item.contains(document.activeElement)) group.summary.focus();
      item.remove();
      group.nodes.delete(id);
    }
    let cursor = group.rows.firstElementChild;
    for (const { key: id, ticketId, client } of members) {
      let item = group.nodes.get(id);
      if (!item) {
        item = el("li");
        const button = el("button", "board-session-action", `${client} · Ticket ${ticketId}`);
        button.type = "button";
        button.addEventListener("click", () => select(id));
        item.append(button);
        group.nodes.set(id, item);
      }
      if (item !== cursor) group.rows.insertBefore(item, cursor);
      cursor = item.nextElementSibling;
    }
    return group.details;
  }

  function replaceGroups(list, entries) {
    let cursor = list.firstElementChild;
    for (const item of entries) {
      if (item !== cursor) list.insertBefore(item, cursor);
      cursor = item.nextElementSibling;
    }
    while (cursor) {
      const next = cursor.nextElementSibling;
      if (cursor.contains(document.activeElement))
        (entries[0]?.firstElementChild ?? root.closest(".pane").querySelector("h2")).focus();
      cursor.remove();
      cursor = next;
    }
  }

  return {
    legends,
    update(frame, snapshot) {
      const rows = snapshot?._rows ?? [];
      const gates = new Map((snapshot?._gates ?? []).map((g) => [g.name, g]));
      const clients = new Map();
      for (const { name } of frame?.rosterStrip ?? []) clients.set(name, []);
      for (const name of gates.keys()) if (!clients.has(name)) clients.set(name, []);
      for (const { ticket, key } of rows) {
        if (!clients.has(ticket.client)) clients.set(ticket.client, []);
        clients.get(ticket.client).push({ ...ticket, key });
      }
      const live = new Set();
      replaceGroups(
        roster,
        [...clients].map(([name, members]) => {
          const key = inspectionKey(SCENE_TARGET.ROSTER, name);
          live.add(key);
          const gate = gates.get(name);
          const status = gate
            ? [gate.attention, gate.stale ? "Stale" : "", gate.laneCap ? "Lane cap" : "", gate.tag, ...gate.detail]
                .filter(Boolean)
                .join(" · ")
            : snapshot?._gateDefaultsAvailable
              ? "Fine"
              : "Status unavailable";
          return drawGroup(key, `${name} · ${plural(members.length, "ticket")}`, status, members);
        }),
      );
      replaceGroups(
        backlog,
        (frame?.tallies ?? []).map(({ stage, count, tickets }) => {
          const key = inspectionKey(SCENE_TARGET.TALLY, stage);
          live.add(key);
          return drawGroup(key, `${stageLabel(stage)} · ${count} waiting`, "", tickets);
        }),
      );
      for (const key of groups.keys()) if (!live.has(key)) groups.delete(key);
    },
    show(target) {
      const label = target.kind === SCENE_TARGET.ROSTER ? target.name : target.stage;
      const group = groups.get(inspectionKey(target.kind, label));
      if (!group) return;
      group.details.open = true;
      group.summary.focus({ preventScroll: true });
      group.summary.scrollIntoView({ block: "nearest" });
    },
    showLegends(entries) {
      const text = entries.map((entry) => `${entry.client} · Ticket ${entry.ticketId}`).join(", ");
      const label = text ? `Completed: ${text}` : "";
      if (legends.textContent !== label) legends.textContent = label;
      if (legends.hidden !== !label) legends.hidden = !label;
    },
  };
}
