import { $, $$, MODE_TEXT, STREAM_NAMES, invoke, noGame, state } from "./core.js";
import { bytes, dur } from "./helpers.js";
import { setPill } from "./nav.js";
import { fmtLeft } from "./console.js";
import { paintHeadlessPower } from "./headless.js";
import { paintBkBar } from "./history.js";

// ============================ status ============================

let statusBusy = false,
  statusAt = 0;
export async function pollStatus() {
  if (statusBusy) return;
  statusBusy = true;
  let s;
  try {
    s = await invoke("status");
  } catch {
    return;
  } finally {
    statusBusy = false;
  }
  state.status = s;
  // one sparkline sample per second, even when polling slower
  const now = Date.now();
  const samples = statusAt ? Math.min(60, Math.max(1, Math.round((now - statusAt) / 1000))) : 1;
  statusAt = now;

  for (const [key, node] of [
    ["server", "nodeServer"],
    ["headless", "nodeHeadless"],
    ["game", "nodeGame"],
  ]) {
    const p = s[key];
    const h = state.hist[key];
    for (let k = 0; k < samples; k++) h.push(p.running ? p.ram : 0);
    h.splice(0, h.length - 60);
    paintNode($(node), p, key, s);
    drawSpark($(node).querySelector(".spark"), h);
  }

  const serverUp = s.server.running && s.portOpen;
  $("link1").classList.toggle("on", serverUp && s.headless.running);
  $("link2").classList.toggle("on", serverUp && s.game.running);
  $("srvPort").textContent = ":" + s.port;
  $("hlRestarts").textContent = s.restarts + (s.restarts === 1 ? " restart" : " restarts");
  $("hlRestarts").style.color = s.restarts ? "var(--warn)" : "";
  $("gameTag").textContent = state.boot?.versions.sptPlayer ? "SPT " + state.boot.versions.sptPlayer : "-";
  $("btnRestartHl").disabled = !s.headless.owned;
  $("btnRestartSrv").disabled = !s.server.owned || s.progress < 100;
  paintHeadlessPower(s);
  if (state.page === "history") paintBkBar();
  $("btnStartGame").disabled = !s.active || s.game.running || !state.boot?.playerDir;

  // while running, the selector shows what is actually running
  const shown = s.active && s.mode ? s.mode : state.mode;
  $$("#modeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.mode === shown));

  // launch button
  const go = $("goBtn");
  const busy = s.active && s.progress < 100;
  const { booting, stageText, prog, meta } = bootInfo(s);
  go.classList.toggle("running", s.active);
  go.classList.toggle("busy", busy);
  $("goLabel").textContent = s.active ? "STOP" : "LAUNCH";
  $("goSub").textContent = s.active
    ? booting
      ? `${stageText} · ${meta}`
      : busy
        ? s.stage + "…"
        : MODE_TEXT[s.mode] + " running"
    : MODE_TEXT[state.mode];
  $("goFill").style.width = s.active ? prog + "%" : "0";
  $("whoBtn").classList.toggle("locked", s.active);
  $("whoBtn").tabIndex = s.active ? -1 : 0;

  // titlebar pill
  const ext = !s.active && (s.server.running || s.headless.running || s.game.running);
  const up = Math.max(s.server.uptime || 0, s.headless.uptime || 0, s.game.uptime || 0);
  if (busy) setPill("busy", stageText, meta, prog);
  else if (s.active) setPill("live", "Live", `${MODE_TEXT[s.mode] || ""} · ${dur(up)}`, null);
  else if (ext) setPill("ext", "Running elsewhere", null, null);
  else setPill("", "Idle", null, null);
  document.body.classList.toggle("is-live", s.active && !busy);
  document.body.classList.toggle("is-busy", busy);

  $$(".tab").forEach((t) => t.classList.toggle("live", s[STREAM_NAMES[+t.dataset.stream]].running));
}

// while the server boots, show what it's doing and how long the last boots took
function bootInfo(s) {
  const booting = s.active && s.progress < 100 && s.bootElapsed != null && !s.portOpen;
  if (!booting) return { booting, stageText: s.stage, prog: s.progress, meta: s.progress + "%" };
  const e = s.bootElapsed,
    x = s.bootExpect;
  return {
    booting,
    stageText: state.bootPhase || "Booting server",
    prog: Math.round(x ? 12 + 50 * Math.min(e / Math.max(x, 1), 0.97) : 12 + 50 * (1 - Math.exp(-e / 45))),
    meta: x ? (x - e > 3 ? `~${fmtLeft(x - e)} left` : "almost ready") : fmtLeft(e),
  };
}

function paintNode(el, p, key, s) {
  const starting =
    s.active &&
    !p.running &&
    s.progress < 100 &&
    ((key === "server" && (s.mode === "full" || s.mode === "host")) ||
      (key === "headless" && s.mode !== "join" && s.progress >= 65) ||
      (key === "game" && !noGame(s.mode) && s.progress >= 85));
  const serverWaiting = key === "server" && p.running && !s.portOpen;
  el.classList.toggle("on", p.running && p.owned && !serverWaiting);
  el.classList.toggle("ext", p.running && !p.owned);
  el.classList.toggle("wait", starting || serverWaiting);
  el.classList.toggle("off", !p.running && !starting);
  el.querySelector(".node-state").textContent = serverWaiting
    ? bootInfo(s).booting
      ? `Booting · ${bootInfo(s).meta}`
      : "Booting…"
    : starting
      ? "Starting…"
      : p.running
        ? p.owned
          ? "Online" + (key === "headless" && s.restarts ? ` · ${s.restarts} restart${s.restarts === 1 ? "" : "s"}` : "")
          : "Running elsewhere"
        : key === "server" && s.active && state.lobby?.online
          ? "On another PC"
          : "Offline";
  el.querySelector(".v-up").textContent = p.running ? dur(p.uptime) : "-";
  el.querySelector(".v-cpu").textContent = p.running ? Math.round(p.cpu) + "%" : "-";
  el.querySelector(".v-ram").textContent = p.running ? bytes(p.ram) : "-";
}

function drawSpark(svg, raw) {
  const n = 60;
  // pad with the oldest sample so a fresh process draws a flat line, not a stub
  const data = Array(n - raw.length)
    .fill(raw[0] || 0)
    .concat(raw);
  const max = Math.max(...data, 1);
  const min = Math.min(...data.filter((v) => v > 0), max) * 0.85;
  const scale = (v) => (v <= 0 ? 32 : 30 - ((v - min) / Math.max(max - min, 1)) * 24);
  const pts = data.map((v, i) => [(i / (n - 1)) * 120, scale(v)]);
  const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  svg.querySelector(".spark-line").setAttribute("d", line);
  svg.querySelector(".spark-area").setAttribute("d", line + ` L120 34 L${pts[0][0].toFixed(1)} 34 Z`);
}
