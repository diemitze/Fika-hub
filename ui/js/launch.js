import { $, noGame, state } from "./core.js";
import { call, confirmBox, toast } from "./helpers.js";
import { pollStatus } from "./status.js";
import { preflight } from "./checks.js";

// ============================ launch ============================

$("goBtn").onclick = async () => {
  const s = state.status;
  if (s?.active) {
    if (!(await confirmBox("Stop everything?", "Closes the game, headless and server that were started from here.", "Stop"))) return;
    $("goBtn").disabled = true;
    await call("stop").catch(() => {});
    $("goBtn").disabled = false;
    return;
  }
  const p = state.profiles.find((x) => x.id === state.profileId);
  if (!noGame(state.mode) && !p) return toast("Pick who you're playing as", true);
  if (state.settings.checkBeforeLaunch) {
    if (!(await preflight())) return;
  } else if (!noGame(state.mode)) {
    if (
      !p.valid &&
      !(await confirmBox(
        "Profile looks incomplete",
        `${p.nickname} is missing parts of its save. The game may refuse it. Launch anyway?`,
        "Launch anyway",
      ))
    )
      return;
  }
  if (!state.settings.checkBeforeLaunch && state.mismatch?.length && state.settings.warnMismatch && !noGame(state.mode)) {
    if (
      !(await confirmBox(
        "Versions don't match",
        state.mismatch.join("\n") + "\n\nMismatched installs usually fail to connect.",
        "Launch anyway",
      ))
    )
      return;
  }
  await call("launch", { mode: state.mode, profile: noGame(state.mode) ? null : state.profileId }).catch(() => {});
  pollStatus();
};

export const hlRaids = () => (state.lobby?.raids || []).filter((r) => r.headless && r.status !== 2).length;
export const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

$("btnRestartHl").onclick = async () => {
  const n = hlRaids();
  if (
    n &&
    !(await confirmBox(
      "Restart headless?",
      `${plural(n, "raid")} running on the headless will end for everyone in them. The server and connected players stay up.`,
      "Restart headless",
    ))
  )
    return;
  await call("restart_headless").catch(() => {});
  toast("Restarting headless");
};
$("btnRestartSrv").onclick = async () => {
  const players = state.lobby?.players?.length || 0;
  const who = players
    ? `${plural(players, "connected player")} (your game included) will be disconnected`
    : "Anyone connected, your game included, will be disconnected";
  const body = `${who}. The headless goes down too and comes back once the server is up again, so raids it hosts will end.`;
  if (!(await confirmBox("Restart the server?", body, "Restart server"))) return;
  await call("restart_server").catch(() => {});
};

$("btnStartGame").onclick = async () => {
  if (!state.profileId) return toast("Pick who you're playing as", true);
  await call("start_game", { profile: state.profileId }).catch(() => {});
};
