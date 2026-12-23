import { $, $$, invoke, state } from "./core.js";
import { toast } from "./helpers.js";
import { saveSettings } from "./settings.js";
import { when } from "./history.js";

// ============================ settings values ============================

export function applySettingValues() {
  $$("[data-set-val]").forEach((i) => {
    if (document.activeElement !== i) i.value = state.settings[i.dataset.setVal] ?? "";
  });
}
$$("[data-set-val]").forEach(
  (i) =>
    (i.onchange = async () => {
      const k = i.dataset.setVal;
      state.settings[k] = i.type === "number" ? Math.max(+i.min || 0, Math.min(+i.max || 1e9, Math.round(+i.value || 0))) : i.value.trim();
      i.value = state.settings[k];
      await saveSettings();
      loadNextRestart();
    }),
);

export async function loadNextRestart() {
  const t = await invoke("next_restart").catch(() => 0);
  $("nextRestartText").textContent = t ? `Next restart ${when(t)}.` : "Local time on this PC.";
}

$("clearCache").onclick = async () => {
  $("clearCache").disabled = true;
  try {
    toast(await invoke("clear_cache"));
  } catch (e) {
    toast(String(e), true);
  }
  $("clearCache").disabled = false;
};

$("discordTest").onclick = async () => {
  $("discordTest").disabled = true;
  try {
    await invoke("discord_test");
    toast("Posted to Discord");
  } catch (e) {
    toast(String(e), true);
  }
  $("discordTest").disabled = false;
};
