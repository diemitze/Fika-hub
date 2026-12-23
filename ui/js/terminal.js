import { $, $$, invoke, state } from "./core.js";
import { ago, avatarHtml, dur, esc, rankName, setHtml } from "./helpers.js";
import { plural } from "./launch.js";

// ============================ terminal + escapes ============================

const ENDINGS = {
  savior: { title: "Savior", line: "Got out to save the rest" },
  survivor: { title: "Survivor", line: "Got out, whatever it cost" },
  debtor: { title: "Debtor", line: "Got out, still owing" },
  fallen: { title: "Fallen", line: "Got out, into the dark" },
};

let escapes = [];
const queue = [];

export async function pollEscapes() {
  const list = await invoke("escape_list").catch(() => null);
  if (!list) return;
  escapes = list;
  paintWayOut();
  if (state.minimized) return;
  const fresh = list.filter((e) => !e.shown);
  if (!fresh.length) return;
  for (const e of fresh) if (!queue.some((q) => same(q, e))) queue.push(e);
  invoke("escapes_seen").catch(() => {});
  if ($("escapeOv").hidden) nextCeremony();
}

const same = (a, b) => a.id === b.id && a.ending === b.ending;

function paintWayOut() {
  // there is no way out before 1.0
  $("wayOut").hidden = /^[0-4]\./.test(state.boot?.versions.sptHost || "");
  $("wayCount").textContent = new Set(escapes.map((e) => e.id)).size;
  const rows = Object.entries(ENDINGS).map(([key, info]) => {
    const who = escapes.filter((e) => e.ending === key).sort((a, b) => a.when - b.when);
    if (!who.length) return `<div class="way locked"><b>???</b><small>Nobody has found this way out</small></div>`;
    const names = who
      .map((e) => `<button class="way-who" data-id="${esc(e.id)}" data-end="${key}" title="Play it again">${esc(e.nickname)}</button>`)
      .join("");
    return `<div class="way ${key}"><b>${info.title}</b><small>${info.line} · first ${ago(who[0].when)}</small><div class="way-names">${names}</div></div>`;
  });
  setHtml($("wayList"), rows.join(""));
  $$(".way-who").forEach((b) => {
    b.onclick = () => {
      const e = escapes.find((x) => x.id === b.dataset.id && x.ending === b.dataset.end);
      if (!e) return;
      queue.push(e);
      if ($("escapeOv").hidden) nextCeremony();
    };
  });
}

// the headline above the launch controls, and the alert state while someone is on Terminal
export function paintHero(lobby) {
  const players = lobby?.players || [];
  const inRaid = players.filter((p) => p.activity === 1);
  const there = inRaid.filter((p) => (p.location || "").toLowerCase() === "terminal").map((p) => p.nickname);

  document.body.classList.toggle("at-terminal", there.length > 0);
  let title = "Ready when you are",
    sub = "Pick how to launch";
  if (there.length) {
    title = there.join(", ") + (there.length > 1 ? " are at Terminal" : " is at Terminal");
    sub = "The way out of Tarkov is open. Leave the server running.";
  } else if (inRaid.length) {
    title = plural(inRaid.length, "player") + " in raid";
    sub = players.length > inRaid.length ? `${players.length - inRaid.length} more online` : "Good hunting";
  } else if (players.length) {
    title = plural(players.length, "player") + " online";
    sub = players.map((p) => p.nickname).join(", ");
  } else if (lobby?.online) {
    title = "Server is up";
    sub = "Waiting for someone to join";
  } else if (state.status?.active) {
    title = "Starting up";
    sub = "Watch the console if it takes a while";
  }
  $("heroTitle").textContent = title;
  $("heroSub").textContent = sub;
}

// Terminal gets its own card in the raid list
export function terminalRaid(r, names, more, players) {
  const since = Math.min(...players.filter((p) => p.activity === 1 && names.includes(p.nickname) && p.since > 0).map((p) => p.since));
  // whole minutes, a ticking value would rebuild the card and restart its animations
  const mins = Number.isFinite(since) ? Math.max(0, Math.floor((Date.now() / 1000 - since) / 60)) : 0;
  const count = names.length + more;
  const title =
    r.status === 0 ? "Heading for the port" : r.status === 2 ? "Leaving the port" : `${plural(count, "player")} about to make it out`;
  const party = names
    .map((n) => {
      const prof = state.profiles.find((p) => p.nickname === n);
      const sub = prof ? [`Lv ${prof.level}`, rankName(prof.leagueRank)].filter(Boolean).join(" · ") : "";
      return `<div class="tm-who"><span class="who-avatar av">${avatarHtml()}</span><div><b>${esc(n)}</b><small>${sub}</small></div></div>`;
    })
    .join("");
  return `<div class="terminal-raid">
    <div class="tm-scene" aria-hidden="true"><i class="tm-sun"></i><i class="tm-port"></i><i class="tm-sea"></i><i class="tm-sea back"></i></div>
    <div class="tm-head"><b>Terminal</b><em>${mins ? mins + "m" : "just arrived"}</em></div>
    <p>${title}</p>
    <div class="tm-party">${party}${more ? `<div class="tm-who"><b>+${more}</b></div>` : ""}</div>
    <div class="tm-route"><span>Tarkov</span><i></i><span>Out</span></div>
  </div>`;
}

// ---- ceremony ----

function nextCeremony() {
  const e = queue.shift();
  if (!e) return;
  const info = ENDINGS[e.ending] || ENDINGS.survivor;
  $("escapeOv").dataset.ending = e.ending;
  $("escName").textContent = e.nickname;
  $("escEnding").textContent = info.title;
  $("escLine").textContent = info.line;
  const rate = e.raids ? Math.round((e.survived / e.raids) * 100) + "%" : "-";
  $("escStats").innerHTML = [
    ["Level", e.level],
    ["Raids", e.raids],
    ["Survived", rate],
    ["Kills", e.kills],
    ["In raid", e.secsInRaid ? dur(e.secsInRaid) : "-"],
    ["Escaped", new Date(e.when * 1000).toLocaleDateString()],
  ]
    .map(([k, v]) => `<div><small>${k}</small><b>${esc(String(v))}</b></div>`)
    .join("");
  $("escapeOv").hidden = false;
  startSky();
}

$("escapeClose").onclick = () => {
  $("escapeOv").hidden = true;
  cancelAnimationFrame(frame);
  if (queue.length) setTimeout(nextCeremony, 250);
};

let frame = 0;
function startSky() {
  const cv = $("escSky"),
    g = cv.getContext("2d");
  const W = (cv.width = cv.clientWidth),
    H = (cv.height = cv.clientHeight),
    sea = H * 0.72;
  const embers = Array.from({ length: 90 }, () => ({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.8 + 0.4, v: Math.random() * 0.5 + 0.15 }));
  const tint = getComputedStyle($("escapeOv")).getPropertyValue("--end").trim();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const t0 = performance.now();

  const draw = (now) => {
    const t = still ? 1 : Math.min(1, (now - t0) / 5000);
    const rise = 1 - (1 - t) ** 3;
    g.clearRect(0, 0, W, H);

    const sunY = sea + 60 - rise * 100;
    const glow = g.createRadialGradient(W / 2, sunY, 0, W / 2, sunY, W * 0.55);
    glow.addColorStop(0, tint + "cc");
    glow.addColorStop(0.25, tint + "44");
    glow.addColorStop(1, tint + "00");
    g.fillStyle = glow;
    g.fillRect(0, 0, W, sea);

    g.fillStyle = "#05070a";
    g.fillRect(0, sea, W, H - sea);
    // light on the water
    g.strokeStyle = tint;
    for (let i = 0; i < 22; i++) {
      const y = sea + 6 + i * i * 0.5;
      const half = (26 + i * 7) * (0.7 + 0.3 * Math.sin(now / 600 + i * 1.7));
      g.globalAlpha = rise * Math.max(0, 0.55 - i * 0.024);
      g.beginPath();
      g.moveTo(W / 2 - half, y);
      g.lineTo(W / 2 + half, y);
      g.stroke();
    }

    g.fillStyle = tint;
    for (const p of embers) {
      if (!still) p.y -= p.v;
      if (p.y < 0) p.y = H;
      g.globalAlpha = 0.5 * rise * (p.y / H);
      g.beginPath();
      g.arc(p.x + Math.sin(now / 900 + p.y / 40) * 6, p.y, p.r, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
    if (!still) frame = requestAnimationFrame(draw);
  };
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
}
