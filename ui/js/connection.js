import { $, invoke, state } from "./core.js";
import { esc, toast } from "./helpers.js";
import { saveSettings } from "./settings.js";

// ============================ connection ============================

const LOOPBACK = (ip) => !ip || ip === "localhost" || ip.startsWith("127.");

export async function loadConnection() {
  const c = await invoke("connection_info").catch(() => null);
  if (!c) return;
  state.conn = c;
  const lan = c.lanIp ? `${c.lanIp}:${c.port}` : null;
  renderLan();
  $("connCopy").disabled = !lan;
  $("srvPort").title = lan ? `Click to copy ${lan} for friends` : "";
  $("serverAddr").placeholder = `127.0.0.1:${c.port}`;
  if (document.activeElement !== $("serverAddr")) $("serverAddr").value = state.settings.serverAddress || "";
  if (document.activeElement !== $("headlessProfile")) $("headlessProfile").value = state.settings.headlessProfile || "";
  $("serverAddrNote").textContent = state.settings.serverAddress
    ? `Game only and Headless only connect to ${c.gameAddr}.`
    : "Game only and Headless only connect to this PC.";
}

// hidden until asked for, so opening Settings on stream doesn't flash the IP
let lanShown = false;
function renderLan() {
  const c = state.conn;
  const lan = c?.lanIp ? `${c.lanIp}:${c.port}` : null;
  $("connLan").textContent = !lan ? "No network found" : lanShown ? lan : "••••••••";
  $("connShow").classList.toggle("on", lanShown);
  $("connShow").title = lanShown ? "Hide address" : "Show address";
  $("connShow").disabled = !lan;
}
$("connShow").onclick = () => {
  lanShown = !lanShown;
  renderLan();
};

async function copyLan() {
  const c = state.conn;
  if (!c?.lanIp) return;
  try {
    await navigator.clipboard.writeText(`${c.lanIp}:${c.port}`);
    toast("Address copied");
  } catch {
    toast("Clipboard unavailable", true);
  }
}
$("connCopy").onclick = copyLan;
$("srvPort").onclick = copyLan;

function checkRow(kind, text) {
  return `<div class="check ${kind}"><span class="dot"></span><span>${esc(text)}</span></div>`;
}

$("connCheck").onclick = async () => {
  await loadConnection();
  const c = state.conn;
  if (!c) return;
  const rows = [];
  if (LOOPBACK(c.bindIp))
    rows.push(
      checkRow(
        "bad",
        `SPT only listens on this PC (ip is ${c.bindIp || "unset"} in http.json). Set it to 0.0.0.0 so friends can reach it.`,
      ),
    );
  else rows.push(checkRow("ok", `SPT listens on ${c.bindIp}.`));
  if (LOOPBACK(c.backendIp))
    rows.push(
      checkRow(
        "warn",
        `backendIp is ${c.backendIp || "unset"}, which sends friends back to their own PC. Set it to ${c.lanIp || "your LAN IP"}, or your public IP for internet play.`,
      ),
    );
  else rows.push(checkRow("ok", `backendIp is ${c.backendIp}.`));
  if (!c.lanIp) rows.push(checkRow("bad", "No LAN address found. Is this PC on a network?"));
  else if (!state.status?.portOpen) rows.push(checkRow("warn", "Start the server to test the port."));
  else {
    $("connCheck").disabled = true;
    const ok = await invoke("check_reach", { addr: `${c.lanIp}:${c.port}` }).catch(() => false);
    $("connCheck").disabled = false;
    rows.push(
      ok
        ? checkRow("ok", `Port ${c.port} answers on ${c.lanIp}. Windows Firewall can still block other PCs. This test runs from here.`)
        : checkRow("bad", `Port ${c.port} doesn't answer on ${c.lanIp}. Check the IP above, then restart the server.`),
    );
  }
  $("connChecks").innerHTML = rows.join("");
};

$("serverAddr").onchange = async () => {
  state.settings.serverAddress = $("serverAddr").value.trim();
  await saveSettings();
  loadConnection();
};
$("headlessProfile").onchange = async () => {
  state.settings.headlessProfile = $("headlessProfile").value.trim();
  await saveSettings();
};
$("serverAddrTest").onclick = async () => {
  await $("serverAddr").onchange();
  const addr = state.conn?.gameAddr;
  if (!addr) return;
  $("serverAddrTest").disabled = true;
  const ok = await invoke("check_reach", { addr }).catch(() => false);
  $("serverAddrTest").disabled = false;
  toast(ok ? `${addr} is reachable` : `Nothing answers at ${addr}`, !ok);
};
