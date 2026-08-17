// End-to-end smoke test: drive the plugin's apply() with a fake ctx and fire
// the two session events it listens for. Should speak two phrases. Also
// exercises the route registrations (stubbed webServer).
import { apply } from "./lib/index.js";

const routes = [];
const handlers = [];
const ctx = {
  on: (eventName, cb) => handlers.push([eventName, cb]),
  effect: (fn) => fn(),
  get: () => void 0,
  webServer: {
    register: (spec) => {
      routes.push(spec);
      return () => {};
    }
  },
  logger: { warn: (...args) => console.log("[warn]", ...args) }
};

apply(ctx, {});

console.log("routes registered:", routes.map((r) => r.path).join(", "));
const [eventName, cb] = handlers[0];
console.log("subscribed to:", eventName);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log("firing turn/end (completed)...");
  cb(null, { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
  await sleep(4000);

  console.log("firing approval/asked (toolName=pwsh)...");
  cb(null, { type: "approval/asked", data: { id: "x", toolName: "pwsh" } });
  await sleep(4000);

  console.log("done");
  process.exit(0);
})();
