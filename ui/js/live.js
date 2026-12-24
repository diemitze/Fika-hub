import { $, state } from "./core.js";
import { avatarHtml, esc, mapName, setHtml } from "./helpers.js";
import { isInRaid, raidParty } from "./lobby.js";
import { plural } from "./launch.js";
import { paintScene } from "./scenes.js";
import { paintHero, terminalRaid } from "./terminal.js";

// ============================ live hero ============================

let picked = null;
let clockFrom = 0;

const raidKey = (r) => r.id || r.host + "|" + r.location;
const isTerminal = (r) => r.location.toLowerCase() === "terminal";

function chooseRaid(raids, l) {
  const me = state.profiles.find((p) => p.id === state.profileId)?.nickname;
  const mine = l.players.find((p) => p.nickname === me);
  return (
    raids.find((r) => raidKey(r) === picked) ||
    (mine && raids.find((r) => isInRaid(mine, r, l.raids))) ||
    raids.find(isTerminal) ||
    raids[0]
  );
}

function chip(p) {
  return `<button class="sq" data-nick="${esc(p.nickname)}" tabindex="0"><span class="who-avatar av">${avatarHtml()}</span>
    <span class="sq-t"><b>${esc(p.nickname)}</b><small>Lv ${p.level} · ${p.side === 1 ? "Scav" : "PMC"}</small></span></button>`;
}

export function paintLive(lobby, hero) {
  const l = lobby || { players: [], raids: [] };
  const raids = l.raids.filter((r) => r.status !== 2);
  const r = chooseRaid(raids, l);
  const inside = r ? l.players.filter((p) => isInRaid(p, r, l.raids)) : [];
  const outside = l.players.filter((p) => !inside.includes(p));

  const terminal = !!r && isTerminal(r);
  $("liveHero").classList.toggle("term", terminal);
  if (terminal) {
    const { shown, more } = raidParty(r, l);
    setHtml($("liveTerm"), terminalRaid(r, shown, more, l.players));
    paintScene($("liveTerm").querySelector(".tm-scene"), r.location);
  } else {
    setHtml($("liveTerm"), "");
    paintScene($("liveScene"), r?.location);
  }
  $("liveTitle").textContent = r ? mapName(r.location) : hero.title;
  if (r) {
    const by = r.headless ? "hosted by the headless" : `hosted by ${r.host || "?"}`;
    $("liveKick").textContent = `${r.status === 0 ? "Loading into raid" : "In raid now"} · ${by}`;
    const count = Math.max(r.players || 0, inside.length);
    $("liveSub").textContent = [plural(count, r.side === 1 ? "Scav" : "PMC") + " in", outside.length && `${outside.length} more online`]
      .filter(Boolean)
      .join(", ");
  } else {
    $("liveKick").textContent = "";
    $("liveSub").textContent = l.players.length ? "Nobody in a raid" : hero.sub;
  }

  const since = Math.min(...inside.map((p) => p.since).filter((t) => t > 0));
  clockFrom = r?.status === 1 && Number.isFinite(since) ? since : 0;
  tickClock();

  $("liveRaids").hidden = raids.length < 2;
  setHtml(
    $("liveRaids"),
    raids
      .map(
        (x) =>
          `<button class="${x === r ? "on" : ""}" data-raid="${esc(raidKey(x))}" tabindex="0">${esc(mapName(x.location))} <small>${esc(x.host || "?")}</small></button>`,
      )
      .join(""),
  );

  // the Terminal card already shows its own party
  setHtml($("liveSquad"), terminal ? "" : inside.map(chip).join(""));
}

$("liveRaids").addEventListener("click", (e) => {
  const b = e.target.closest("[data-raid]");
  if (!b) return;
  picked = b.dataset.raid;
  paintHero(state.lobby);
});

function tickClock() {
  $("liveClock").hidden = !clockFrom;
  if (!clockFrom) return;
  const s = Math.max(0, Math.floor(Date.now() / 1000 - clockFrom));
  const two = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  $("liveTime").textContent = (h ? h + ":" : "") + two(Math.floor(s / 60) % 60) + ":" + two(s % 60);
}
setInterval(() => !state.minimized && state.page === "dashboard" && tickClock(), 1000);

$("btnStopLive").onclick = () => $("goBtn").click();
