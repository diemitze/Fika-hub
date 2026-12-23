import { $$, invoke, state } from "./core.js";
import { toast } from "./helpers.js";

// ============================ settings ============================

export function saveSettings() {
  return invoke("save_settings", { settings: state.settings });
}
$$("[data-set]").forEach(
  (i) =>
    (i.onchange = () => {
      state.settings[i.dataset.set] = i.checked;
      saveSettings();
    }),
);
$$("#displaySeg button").forEach(
  (b) =>
    (b.onclick = () => {
      state.settings.displayMode = b.dataset.display;
      $$("#displaySeg button").forEach((x) => x.classList.toggle("on", x === b));
      saveSettings();
      toast(b.dataset.display ? `Game will start ${b.textContent.toLowerCase()}` : "Window mode left alone");
    }),
);
