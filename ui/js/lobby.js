import { $, ACTIVITY, invoke, state } from "./core.js";
import { avatarHtml, dur, esc, mapName, setHtml } from "./helpers.js";
import { countTo } from "./install.js";
import { paintScene } from "./scenes.js";
import { paintHero, terminalRaid } from "./terminal.js";

// ============================ lobby ============================

let lobbyBusy = false;
export async function pollLobby() {
  if (lobbyBusy) return;
  lobbyBusy = true;
  try {
    renderLobby(await invoke("lobby", { session: state.profileId }).catch(() => null));
  } finally {
    lobbyBusy = false;
  }
}

// Fika has no transit or connecting state, so these are worked out from presence plus the raid list
const firstSeen = new Map();
let seenBaseline = false;
function noteArrivals(players) {
  const now = Date.now();
  const names = new Set(players.map((p) => p.nickname));
  for (const n of [...firstSeen.keys()]) if (!names.has(n)) firstSeen.delete(n);
  for (const n of names) if (!firstSeen.has(n)) firstSeen.set(n, seenBaseline ? now : 0);
  seenBaseline = true;
}

// two raids can share a map, so the map only decides when the raid id is unknown
export function isInRaid(p, r, raids) {
  if (p.activity !== 1) return false;
  if (p.matchId && raids.some((x) => x.id === p.matchId)) return r.id === p.matchId;
  return (p.location || "").toLowerCase() === r.location.toLowerCase();
}

export function raidParty(r, l) {
  const host = r.host || "?";
  const mates = l.players.filter((p) => isInRaid(p, r, l.raids) && p.nickname !== host);
  const shown = [host, ...mates.map((p) => p.nickname)].slice(0, 4);
  return { host, shown, more: Math.max(0, (r.players || 0) - shown.length) };
}

export function playerStatus(p, raids) {
  if (p.activity === 1) {
    const raid = (raids || []).find((r) => r.id && r.id === p.matchId);
    const map = p.location ? mapName(p.location) : "";
    const side = p.side === 1 ? "Scav" : "PMC";
    if (raid?.status === 2) return { text: "Leaving raid" + (map ? " · " + map : ""), cls: "raid" };
    if (!p.started || raid?.status === 0) return { text: "Loading" + (map ? " into " + map : " into raid") + " · " + side, cls: "load" };
    return { text: "In raid" + (map ? " · " + map : "") + " · " + side, cls: "raid" };
  }
  if (p.activity === 0 && Date.now() - (firstSeen.get(p.nickname) || 0) < 20000) return { text: "Connecting", cls: "load" };
  return { text: ACTIVITY[p.activity] || "Unknown", cls: "" };
}

function renderLobby(l) {
  const away = !!state.settings?.serverAddress && ["join", "headless"].includes(state.mode);
  const down = away ? "The server isn't answering." : "Start the server to see raids.";
  state.lobby = l;
  paintHero(l);
  const raids = l?.raids || [];
  const players = l?.players || [];
  // one failed poll must not forget who was already here
  if (l?.online) noteArrivals(players);
  $("fikaSrvVer").textContent = l?.online ? "Fika server " + (l.version || "?") : "server offline";
  countTo($("raidCount"), raids.length);
  countTo($("onlineCount"), players.length);

  const raidRows = raids.length
    ? raids
        .map((r) => {
          const cls = r.status === 0 ? "loading" : r.status === 2 ? "done" : "";
          const st = ["Loading", "In raid", "Finished"][r.status] || "Unknown";
          const { shown, more } = raidParty(r, l);
          const tip = (n, i) => esc(n) + (i === 0 ? (r.headless ? " (headless host)" : " (host)") : "");
          const stack =
            shown
              .map(
                (n, i) =>
                  `<span class="who-avatar av${i === 0 && r.headless ? " hl-host" : ""}" title="${tip(n, i)}">${avatarHtml()}</span>`,
              )
              .join("") + (more ? `<span class="who-avatar av-more">+${more}</span>` : "");
          // while live the banner already shows the Terminal card
          if (r.location.toLowerCase() === "terminal" && !document.body.classList.contains("is-live"))
            return terminalRaid(r, shown, more, players);
          return `<div class="lobby-raid ${cls}">
          <span class="rdot"></span>
          <b>${esc(mapName(r.location))}</b>
          <div class="raid-stack">${stack}</div>
          <div class="raid-tags">${r.headless ? '<span class="tag hl"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M9 20h6M12 16v4"/></svg>Headless</span>' : ""}<span class="tag">${r.side === 1 ? "Scav" : "PMC"}</span></div>
          <span class="rstat ${r.status === 1 ? "live" : ""}">${st}</span>
        </div>`;
        })
        .join("")
    : `<div class="empty"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>${l?.online ? "No raids running." : down}</div>`;
  setHtml($("raidList"), raidRows);
  $("raidList")
    .querySelectorAll(".tm-scene")
    .forEach((el) => paintScene(el, "terminal"));

  const playerRows = players.length
    ? players
        .map((p) => {
          const st = playerStatus(p, raids);
          const since = p.since && p.activity !== 0 ? " · " + dur(Math.max(0, Math.floor(Date.now() / 1000 - p.since))).split(" ")[0] : "";
          return `<div class="player click" data-nick="${esc(p.nickname)}" role="button" tabindex="0"><div class="who-avatar av">${avatarHtml()}</div>
          <div class="p-name"><b>${esc(p.nickname)}</b><small>Level ${p.level}</small></div>
          <span class="act ${st.cls}">${esc(st.text)}${since}</span></div>`;
        })
        .join("")
    : `<div class="empty"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 0 1 0 7M21 20c0-2.6-1.6-4.8-4-5.6"/></svg>${l?.online ? "Nobody online yet." : "Nobody online."}</div>`;
  setHtml($("playerList"), playerRows);
}
