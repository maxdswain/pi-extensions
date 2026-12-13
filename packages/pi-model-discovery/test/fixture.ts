import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import modelDiscovery from "../src/index.ts";

// A reload constructs a new extension instance and a new completion promise.
export function observer() {
  let done: Promise<void>;
  return {
    bind(pi: ExtensionAPI, cwd: string) {
      done = new Promise(resolve => {
        const off = pi.events.on("model-discovery:ready", () => {
          off();
          resolve();
        });
      });
      modelDiscovery(pi, cwd);
    },
    ready: () => done,
  };
}
