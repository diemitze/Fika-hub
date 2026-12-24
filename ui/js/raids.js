import { $, invoke, state } from "./core.js";
import { bytes, call, confirmBox, dur, esc, human, mapName } from "./helpers.js";
import { plural } from "./launch.js";
import { when } from "./history.js";

// ============================ raids ============================

const RAID_END = {
  finished: ["ok", "Finished"],
  "headless crashed": ["bad", "Headless crashed"],
  "server stopped": ["warn", "Server stopped"],
};

export async function loadRaids() {
  const r = await invoke("raids_list", { limit: RAIDS_KEPT }).catch(() => null);
  if (!r) return;
  // redrawing every poll would close the map dropdown, so only on news (or for the live timers)
  const key = JSON.stringify(r) + Math.floor(Date.now() / 30000) + myNick();
  if (key === state.raidKey) return;
  state.raidKey = key;
  state.raidData = r;
  renderRaids();
}
// matches KEEP in raids.rs, older ones are trimmed from disk
const RAIDS_KEPT = 500;
const RAIDS_PAGE = 50;

function myNick() {
  return state.profiles.find((p) => p.id === state.profileId)?.nickname;
}

function raidPlayersHtml(players) {
  return players
    .map((p) => {
      if (typeof p === "string") return `<span class="rp">${esc(p)}</span>`;
      const bits = [];
      if (p.kills) bits.push(plural(p.kills, "kill"));
      if (p.bossKills) bits.push(plural(p.bossKills, "boss kill"));
      if (p.xp) bits.push(human(p.xp) + " XP");
      return `<span class="rp"><b>${esc(p.name)}</b>${p.outcome ? `<span class="out ${p.outcome}">${p.outcome}</span>` : ""}${bits.length ? `<span class="muted">${bits.join(" · ")}</span>` : ""}</span>`;
    })
    .join("");
}

function renderRaids() {
  const d = state.raidData || { done: [], live: [] };
  const done = d.done.slice().reverse();

  const maps = [...new Set(done.map((r) => r.map.toLowerCase()))].sort((a, b) => mapName(a).localeCompare(mapName(b)));
  const sel = $("raidMap");
  const want = state.raidMap || "all";
  const opts = `<option value="all">All maps</option>` + maps.map((m) => `<option value="${esc(m)}">${esc(mapName(m))}</option>`).join("");
  if (sel.innerHTML !== opts) sel.innerHTML = opts;
  sel.value = maps.includes(want) ? want : "all";
  sel.disabled = maps.length < 2;
  const shown = sel.value === "all" ? done : done.filter((r) => r.map.toLowerCase() === sel.value);

  // stats follow the map filter, and "you" is whoever is picked under Playing as
  const me = myNick();
  const mine = shown.flatMap((r) => r.players.filter((p) => p.name === me));
  const surv = mine.filter((p) => p.outcome === "survived").length;
  const died = mine.filter((p) => p.outcome === "died").length;
  const time = shown.reduce((s, r) => s + Math.max(0, r.end - r.start), 0);
  const bad = shown.filter((r) => r.why !== "finished").length;
  const peak = Math.max(0, ...shown.map((r) => r.peakRam || 0));
  const tiles = [
    [
      "Raids",
      shown.length,
      shown.length
        ? "avg " + dur(Math.round(time / shown.length)) + (d.done.length >= RAIDS_KEPT ? ` · last ${RAIDS_KEPT}` : "")
        : "none yet",
    ],
    ["Time in raid", time ? dur(time) : "-", plural(new Set(shown.map((r) => r.map.toLowerCase())).size, "map")],
    [me ? `${me} survived` : "Survival", surv + died ? Math.round((surv / (surv + died)) * 100) + "%" : "-", `${surv} out, ${died} dead`],
    ["Kills", mine.reduce((s, p) => s + (p.kills || 0), 0), human(mine.reduce((s, p) => s + (p.xp || 0), 0)) + " XP earned"],
    ["Headless peak", peak ? bytes(peak) : "-", "highest RAM in one raid"],
    ["Cut short", bad, bad ? "crashes or server stops" : "every raid finished"],
  ];
  $("raidStats").innerHTML = tiles
    .map(([k, v, s]) => `<div class="card raid-stat"><small>${esc(k)}</small><b>${esc(v)}</b><span>${esc(s)}</span></div>`)
    .join("");

  $("raidLiveCard").hidden = !d.live.length;
  $("raidLiveCount").textContent = d.live.length;
  const now = Date.now() / 1000;
  $("raidLive").innerHTML = d.live
    .map((r) => {
      const len = r.start ? dur(Math.round(now - r.start)) : "loading";
      const sub = [`Started by ${r.host || "?"}`, r.headless && r.peakRam && `headless peak ${bytes(r.peakRam)}`]
        .filter(Boolean)
        .join(" · ");
      return `<div class="raid-row live"><div class="raid-top"><b>${esc(mapName(r.map))}</b>
        <span class="mod-tag">${r.side === 1 ? "Scav" : "PMC"}</span>${r.headless ? '<span class="tag hl">Headless</span>' : ""}
        ${r.hlCrashed ? '<span class="mod-tag bad">Headless crashed</span>' : ""}<div class="spacer"></div><span class="muted small">${len}</span></div>
        <div class="raid-sub">${esc(sub)}</div>${r.players.length ? `<div class="raid-players">${raidPlayersHtml(r.players)}</div>` : ""}</div>`;
    })
    .join("");

  $("raidPastCount").textContent = shown.length;
  $("raidPast").innerHTML = shown.length
    ? shown
        .slice(0, state.raidAll ? RAIDS_KEPT : RAIDS_PAGE)
        .map((r) => {
          const [cls, label] = RAID_END[r.why] || ["", r.why];
          const sub = [
            `Started by ${r.host || "?"}`,
            r.loading > 5 && `${dur(r.loading)} loading`,
            r.headless && r.peakRam && `headless peak ${bytes(r.peakRam)}, avg CPU ${r.avgCpu}%`,
          ]
            .filter(Boolean)
            .join(" · ");
          return `<div class="raid-row ${cls}"><div class="raid-top"><b>${esc(mapName(r.map))}</b>
        <span class="mod-tag">${r.side === 1 ? "Scav" : "PMC"}</span>${r.headless ? '<span class="tag hl">Headless</span>' : ""}
        <span class="mod-tag ${cls}">${esc(label)}</span><div class="spacer"></div>
        <span class="muted small">${when(r.start)} · ${dur(Math.max(0, r.end - r.start))}</span></div>
        <div class="raid-sub">${esc(sub)}</div>${r.players.length ? `<div class="raid-players">${raidPlayersHtml(r.players)}</div>` : ""}</div>`;
        })
        .join("") + raidMoreHtml(shown.length)
    : `<div class="empty">${done.length ? "No raids on this map yet." : "No raids recorded yet. Raids on a server started from Fika Hub show up here once they end."}</div>`;
}

function raidMoreHtml(total) {
  if (total <= RAIDS_PAGE) return "";
  return `<button class="ghost sm hist-more" id="raidMore">${state.raidAll ? "Show fewer" : `Show ${total - RAIDS_PAGE} older`}</button>`;
}
$("raidPast").addEventListener("click", (e) => {
  if (e.target.id !== "raidMore") return;
  state.raidAll = !state.raidAll;
  renderRaids();
});

$("raidMap").onchange = () => {
  state.raidMap = $("raidMap").value;
  renderRaids();
};
$("raidClear").onclick = async () => {
  if (!(await confirmBox("Clear raid history?", "Every recorded raid summary is removed.", "Clear"))) return;
  await call("raids_clear").catch(() => {});
  loadRaids();
};
setInterval(() => !state.minimized && state.page === "raids" && loadRaids(), 5000);
