import { $, $$, T, appWindow, invoke, state } from "./core.js";
import { call, confirmBox } from "./helpers.js";
import { saveUi } from "./boot.js";
import { loadConnection } from "./connection.js";
import { closeWhoMenu } from "./profile.js";
import { renderLog, renderRuns, setStream, updateBadges } from "./console.js";
import { isDirty, leaveDirty, loadConfigRoots, saveConfig } from "./configs.js";
import { loadRaids } from "./raids.js";
import { loadHistory } from "./history.js";
import { loadNextRestart } from "./setting-values.js";
import { loadModPages } from "./modpages.js";
import { pollFeed } from "./feed.js";

// ============================ window + nav ============================

$("winMin").onclick = () => appWindow?.minimize();
$("winMax").onclick = () => appWindow?.toggleMaximize();
let closing = false;
async function requestClose() {
  if (closing) return;
  closing = true;
  try {
    const s = state.status;
    const owns = s && (s.server.owned || s.headless.owned || s.game.owned);
    if (
      owns &&
      !(await confirmBox("Quit Fika Hub?", "This stops the server, headless and game that were started from here.", "Stop and quit"))
    )
      return;
    if (isDirty() && !(await leaveDirty())) return;
    await call("quit").catch(() => {});
  } finally {
    closing = false;
  }
}
$("winClose").onclick = requestClose;
// the backend only holds back the window close once it knows someone is listening
T.event
  .listen("close-requested", requestClose)
  .then(() => invoke("close_guard"))
  .catch(() => {});

export function goto(page) {
  state.page = page;
  $$(".rail-btn").forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  moveRailInd();
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === "page-" + page));
  if (page === "console") {
    state.logSeen = [...state.logErr];
    state.badSeen[state.stream] = state.logBad[state.stream];
    renderRuns();
    renderLog(true);
    updateBadges();
  }
  // cfg.root comes back from the saved UI state, so it can't tell whether the list was scanned yet
  if (page === "configs" && !state.cfg.scanned) loadConfigRoots();
  if (page === "settings") {
    loadConnection();
    loadNextRestart();
  }
  if (page === "dashboard") pollFeed();
  if (page === "history") loadHistory();
  if (page === "raids") loadRaids();
  if (page === "modpages") loadModPages();
  saveUi();
}
$$(".rail-btn").forEach((b) => (b.onclick = () => goto(b.dataset.page)));

// one indicator that slides between buttons instead of each button drawing its own
function moveRailInd() {
  const b = document.querySelector(".rail-btn.active");
  const ind = $("railInd");
  if (!b) return;
  ind.style.transform = `translateY(${b.offsetTop + 12}px)`;
  ind.style.height = b.offsetHeight - 24 + "px";
}
window.addEventListener("resize", moveRailInd);
requestAnimationFrame(moveRailInd);

export function setPill(cls, text, meta, progress) {
  const pill = $("stackPill");
  const t = $("stackPillText");
  pill.className = "stack-pill " + cls;
  if (t.textContent !== text) {
    t.textContent = text;
    // restart the slide-in so every state change reads as one
    t.classList.remove("swap");
    void t.offsetWidth;
    t.classList.add("swap");
  }
  $("stackPillMeta").hidden = !meta;
  $("stackPillMeta").textContent = meta || "";
  $("stackPillBar").style.width = progress == null ? "0" : progress + "%";
}
$$("[data-open]").forEach((b) => (b.onclick = () => call("open_folder", { which: b.dataset.open }).catch(() => {})));
$$("[data-goto-log]").forEach(
  (b) =>
    (b.onclick = () => {
      setStream(+b.dataset.gotoLog);
      goto("console");
    }),
);

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === "s" && state.page === "configs") {
    e.preventDefault();
    saveConfig();
  }
  if (e.ctrlKey && e.key.toLowerCase() === "f" && state.page === "console") {
    e.preventDefault();
    $("logSearch").focus();
  }
  if (e.ctrlKey && e.key.toLowerCase() === "f" && state.page === "configs") {
    e.preventDefault();
    $(state.cfgView === "raw" ? "cfgFind" : "cfgKeySearch").focus();
  }
  if (e.key === "Escape") closeWhoMenu();
});
