export const T = window.__TAURI__;
export const invoke = T.core.invoke;
export const appWindow = T.window.getCurrentWindow();
export const $ = (id) => document.getElementById(id);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const MAPS = {
  bigmap: "Customs",
  factory4_day: "Factory",
  factory4_night: "Night Factory",
  interchange: "Interchange",
  laboratory: "The Lab",
  lighthouse: "Lighthouse",
  rezervbase: "Reserve",
  shoreline: "Shoreline",
  woods: "Woods",
  tarkovstreets: "Streets",
  sandbox: "Ground Zero",
  sandbox_high: "Ground Zero 21+",
  labyrinth: "Labyrinth",
  terminal: "Terminal",
};
export const ACTIVITY = ["In menu", "In raid", "In stash", "In hideout", "On the flea"];
export const MODE_TEXT = { full: "Full stack", host: "Host only", join: "Game only", headless: "Headless only" };
// modes that never start the player's game
export const noGame = (m) => m === "host" || m === "headless";
export const STREAM_NAMES = ["server", "headless", "game"];

export const state = {
  boot: null,
  settings: null,
  status: null,
  profiles: [],
  profileId: null,
  mode: "full",
  page: "dashboard",
  hist: { server: [], headless: [], game: [] },
  logs: [[], [], []],
  issues: [],
  logOpen: [null, null, null],
  minimized: false,
  logSeq: [-1, -1, -1],
  logErr: [0, 0, 0],
  logSeen: [0, 0, 0],
  logBad: [0, 0, 0],
  badSeen: [0, 0, 0],
  bootPhase: null,
  runs: [[], [], []],
  runView: ["current", "current", "current"],
  stream: 0,
  level: "all",
  cfg: { root: null, entries: [], open: null, stamp: null, original: "" },
};
