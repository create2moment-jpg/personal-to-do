import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// End-to-end tests run against a synthetic demo workspace (scripts/e2e-server.sh).
// Build the UI first: `npm run build`.
//
// Every worker has its own app, its own data and its own fake model, so spec files that run at the same time cannot see
// each other's work. Inside one worker the files run one after the other against one app, as they always did.
// PPOS_E2E_WORKERS=1 is the old way. The second worker's ports are 1000 higher.
const workers = Number(process.env.PPOS_E2E_WORKERS ?? 2);
const basePort = Number(process.env.PPOS_E2E_PORT ?? 8799);
const baseLlmPort = Number(process.env.PPOS_E2E_LLM_PORT ?? 11999);
const shift = (worker: number) => worker * 1000;
// Playwright reads this file again in every worker and tells it there which one it is.
const port = basePort + shift(Number(process.env.TEST_PARALLEL_INDEX ?? 0));

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // the e2e server runs with this fixed API token (scripts/e2e-server.sh), which also sets PPOS_REQUIRE_PAIRING=false: the
    // browser under test cannot open a pairing link (real installs pair every browser; that opt-out is for tests only)
    extraHTTPHeaders: { Authorization: "Bearer e2e-local-token-0123456789abcdefghij" },
    viewport: { width: 1600, height: 1000 },
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } } }],
  webServer: Array.from({ length: workers }, (_, worker) => ({
    command: "bash ../../scripts/e2e-server.sh",
    url: `http://127.0.0.1:${basePort + shift(worker)}/healthz`,
    env: {
      PPOS_E2E_PORT: String(basePort + shift(worker)),
      PPOS_E2E_LLM_PORT: String(baseLlmPort + shift(worker)),
      // a stand-in for whisper.cpp: no speech model is needed, and no real recording is made (e2e/speaking.spec.ts)
      PPOS_SPEECH_PROGRAM: fileURLToPath(new URL("./e2e/fixtures/fake-whisper.sh", import.meta.url)),
      PPOS_SPEECH_MODEL: fileURLToPath(new URL("./e2e/fixtures/fake-whisper.sh", import.meta.url)),
    },
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 }, // lets the script remove its data folder
    timeout: 60_000,
  })),
});
