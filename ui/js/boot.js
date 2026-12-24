import { pollEscapes } from "./terminal.js";
import { $, $$, appWindow, invoke, state } from "./core.js";
import { toast } from "./helpers.js";
import { goto } from "./nav.js";
import { loadConnection } from "./connection.js";
import { refreshProfiles, renderMode } from "./profile.js";
import { pollStatus } from "./status.js";
import { pollLobby } from "./lobby.js";
import { pollLogs, resetRuns } from "./console.js";
import { loadConfigRoots } from "./configs.js";
import { setCfgView } from "./config-form.js";
import { paintInstall, refreshHealth } from "./install.js";
import { loadRaids } from "./raids.js";
import { pollFeed } from "./feed.js";
import { applySettingValues } from "./setting-values.js";

// ============================ boot + setup ============================

export async function boot() {
  [0, 1, 2].forEach(resetRuns);
  let b;
  try {
    b = await invoke("boot");
  } catch (e) {
    toast(String(e), true);
    return;
  }
  applyBoot(b);
  state.mode = b.settings.launchMode || "full";
  state.profileId = b.settings.lastProfile;
  renderMode();
  await restoreUi();
  if (b.hostProblem) showSetup();
  await refreshProfiles().catch(() => {});
  refreshHealth();
  every(30000, Infinity, () => !state.status?.active && refreshHealth());
  loadConnection();
  pollFeed();
  pollStatus();
  every(1000, 5000, pollStatus);
  // slower only, the backend drops lines if the UI falls too far behind
  every(500, 1500, pollLogs);
  pollLobby();
  every(3000, 15000, pollLobby);
  pollEscapes();
  every(5000, 15000, pollEscapes);
  every(15000, 60000, () => refreshProfiles().catch(() => {}));
  setInterval(checkMinimized, 500);
  window.addEventListener("focus", checkMinimized);
  document.addEventListener("visibilitychange", checkMinimized);
}

function every(ms, idleMs, fn) {
  let last = 0;
  setInterval(() => {
    if (state.minimized && Date.now() - last < idleMs) return;
    last = Date.now();
    fn();
  }, ms);
}

// document.hidden isn't dependable in WebView2, so ask the window too
async function checkMinimized() {
  const m = document.hidden || (await appWindow.isMinimized().catch(() => false));
  if (m === state.minimized) return;
  state.minimized = m;
  if (m) return;
  pollStatus();
  pollLogs();
  pollLobby();
  refreshProfiles().catch(() => {});
  if (!state.status?.active) refreshHealth();
  if (state.page === "raids") loadRaids();
}

// ---- remembered UI state (ui.json next to settings) ----
const UI_TOGGLES = ["logWrap", "logNoise", "logMask", "logFollow", "cfgAll"];
let uiReady = false,
  uiT;
export function saveUi() {
  if (!uiReady) return;
  clearTimeout(uiT);
  uiT = setTimeout(() => {
    const ui = {
      page: state.page,
      stream: state.stream,
      level: state.level,
      cfgRoot: state.cfg.root,
      bkSrc: state.bk.src,
      cfgView: state.cfgView,
    };
    UI_TOGGLES.forEach((id) => (ui[id] = $(id).checked));
    invoke("ui_state_set", { ui }).catch(() => {});
  }, 400);
}
UI_TOGGLES.forEach((id) => $(id).addEventListener("change", saveUi));

async function restoreUi() {
  const ui = (await invoke("ui_state_get").catch(() => null)) || {};
  UI_TOGGLES.forEach((id) => typeof ui[id] === "boolean" && ($(id).checked = ui[id]));
  $("logView").classList.toggle("wrap", $("logWrap").checked);
  if (["all", "warn", "error", "context"].includes(ui.level)) {
    state.level = ui.level;
    $$("#levelSeg button").forEach((x) => x.classList.toggle("on", x.dataset.level === ui.level));
  }
  if ([0, 1, 2].includes(ui.stream)) {
    state.stream = ui.stream;
    $$(".tab").forEach((t) => t.classList.toggle("active", +t.dataset.stream === ui.stream));
  }
  if (typeof ui.cfgRoot === "string") state.cfg.root = ui.cfgRoot;
  if (ui.cfgView === "raw") setCfgView("raw");
  if (["all", "spt", "app"].includes(ui.bkSrc)) {
    state.bk.src = ui.bkSrc;
    $$("#bkFilter button").forEach((x) => x.classList.toggle("on", x.dataset.src === ui.bkSrc));
  }
  if (ui.page && ui.page !== "dashboard" && $("page-" + ui.page)) goto(ui.page);
  uiReady = true;
}

function applyBoot(b) {
  state.boot = b;
  state.settings = b.settings;
  const v = b.versions;
  paintInstall(b);
  $("chipSpt").textContent = "SPT " + (v.sptHost || "?");
  $("chipFika").textContent = "Fika " + (v.fikaHost || "?");

  // only matters when both sides could be read
  const sptBad = v.sptHost && v.sptPlayer && v.sptHost !== v.sptPlayer;
  const fikaBad = v.fikaHost && v.fikaPlayer && v.fikaHost !== v.fikaPlayer;
  $("chipSpt").classList.toggle("bad", !!sptBad);
  $("chipFika").classList.toggle("bad", !!fikaBad);
  const parts = [];
  if (sptBad) parts.push(`SPT ${v.sptHost} on the host vs ${v.sptPlayer} in your game`);
  if (fikaBad) parts.push(`Fika ${v.fikaHost} on the host vs ${v.fikaPlayer} in your game`);
  $("mismatchBanner").hidden = !parts.length;
  $("mismatchText").textContent = parts.join(" · ") + ". Update the older one or you likely won't connect.";
  state.mismatch = parts;

  $("setHost").textContent = b.hostDir || "Not set";
  $("setHostNote").textContent = b.hostProblem || (b.hostFromExe ? "Detected from where the launcher sits." : "");
  $("setHostNote").className = b.hostProblem ? "bad" : "";
  $("browseHost").disabled = b.hostFromExe;
  $("setPlayer").textContent = b.playerDir || "Not set (host only)";
  $("setPlayerNote").textContent = b.playerProblem || (v.sptPlayer ? `SPT ${v.sptPlayer} · Fika ${v.fikaPlayer || "?"}` : "");
  $("setPlayerNote").className = b.playerProblem ? "bad" : "";
  $("setHeadless").textContent = b.headlessDir || b.settings.headlessDir || "Not found";
  $("setHeadlessNote").textContent =
    b.headlessProblem || (b.headlessSeparate ? "Separate from the host install." : "Same as the host install.");
  $("setHeadlessNote").className = b.headlessProblem ? "bad" : "";
  $("resetHeadless").hidden = !b.headlessSeparate;

  $$("[data-set]").forEach((i) => (i.checked = !!b.settings[i.dataset.set]));
  applySettingValues();
  $$("#displaySeg button").forEach((x) => x.classList.toggle("on", x.dataset.display === (b.settings.displayMode || "")));
  $("aboutText").textContent = `Fika Hub ${b.appVersion} · by 20fpsguy`;
}

function showSetup() {
  const b = state.boot;
  $("setup").hidden = false;
  $("stepHost").classList.toggle("done", !b.hostProblem);
  $("setupHostText").textContent = b.hostDir || "Where the SPT server lives.";
  $("setupHostBtn").hidden = b.hostFromExe;
  $("stepPlayer").classList.toggle("done", !!b.playerDir && !b.playerProblem);
  $("setupPlayerText").textContent = b.playerDir || "The copy you play on. Skip it if you only host.";
  $("stepHeadless").classList.toggle("done", !b.headlessProblem);
  $("setupHeadlessText").textContent = b.headlessDir || b.headlessProblem || "Only if the headless isn't in the host install.";
  $("setupDone").disabled = !!b.hostProblem;
}

async function browse(kind) {
  const path = await invoke("pick_folder");
  if (!path) return null;
  try {
    const b = await invoke("set_dir", { kind, path });
    applyBoot(b);
    $("setupErr").hidden = true;
    await refreshProfiles();
    if (state.cfg.root) loadConfigRoots();
    return b;
  } catch (e) {
    $("setupErr").textContent = String(e);
    $("setupErr").hidden = $("setup").hidden;
    toast(String(e), true);
    return null;
  }
}
$("setupHostBtn").onclick = async () => {
  await browse("host");
  showSetup();
};
$("setupPlayerBtn").onclick = async () => {
  await browse("player");
  showSetup();
};
$("setupDone").onclick = () => ($("setup").hidden = true);
$("browseHost").onclick = () => browse("host");
$("browsePlayer").onclick = () => browse("player");
$("setupHeadlessBtn").onclick = async () => {
  await browse("headless");
  showSetup();
};
$("browseHeadless").onclick = () => browse("headless");
$("resetHeadless").onclick = async () => {
  try {
    applyBoot(await invoke("set_dir", { kind: "headless", path: "" }));
  } catch (e) {
    toast(String(e), true);
  }
};
