import { $, state } from "./core.js";
import { call, confirmBox, toast } from "./helpers.js";
import { hlRaids, plural } from "./launch.js";
import { pollStatus } from "./status.js";

// ============================ headless power ============================

$("btnHlPower").onclick = async () => {
  const s = state.status;
  if (s?.headless.owned) {
    const n = hlRaids();
    if (
      n &&
      !(await confirmBox("Stop headless?", `${plural(n, "raid")} running on the headless will end for everyone in them.`, "Stop headless"))
    )
      return;
    await call("stop_headless").catch(() => {});
    toast("Headless stopped. It stays down until you start it");
  } else {
    await call("start_headless").catch(() => {});
    toast("Starting headless");
  }
  pollStatus();
};

export function paintHeadlessPower(s) {
  const b = $("btnHlPower");
  b.textContent = s.headless.owned ? "Stop" : "Start";
  b.disabled = !(s.headless.owned || s.canStartHeadless);
}
