import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

const audioFile =
  process.env.LIVE_AUDIO_FILE ??
  fileURLToPath(
    new URL("./tests/live/fixtures/exchange-rate.wav", import.meta.url),
  );

export default defineConfig({
  ...base,
  testDir: "tests/live",
  timeout: 120000,
  use: {
    ...base.use,
    baseURL: "http://127.0.0.1:4174",
    launchOptions: {
      args: [
        ...(base.use?.launchOptions?.args ?? []),
        `--use-file-for-fake-audio-capture=${audioFile}%noloop`,
      ],
    },
  },
  webServer: {
    command: "npm run dev",
    url: "http://127.0.0.1:4174",
    env: { PORT: "4174" },
    reuseExistingServer: false,
    timeout: 30000,
    stdout: "pipe",
  },
});
