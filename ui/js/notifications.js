import { $, T } from "./core.js";
import { call, toast } from "./helpers.js";
import { goto } from "./nav.js";
import { setStream } from "./console.js";
import { toggleIssues } from "./issues.js";

// ============================ notifications ============================

// toasts are sent by the backend; clicking one lands here with where to go
T.event.listen("open-page", (e) => {
  const [page, stream] = String(e.payload).split(":");
  if (stream != null) setStream(+stream);
  goto(page);
  if (page === "console" && stream != null) toggleIssues(true);
});
$("notifyTest").onclick = () => {
  call("notify_test").catch(() => {});
  toast("Sent. If nothing shows, check Windows notification settings for Fika Hub.");
};
