import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

export default defineConfig({
  ...base,
  testDir: "tests/live",
  timeout: 90000,
  use: {
    ...base.use,
    baseURL: "http://127.0.0.1:4174",
    launchOptions: {
      args: [
        ...(base.use?.launchOptions?.args ?? []),
        ...(process.env.LIVE_AUDIO_FILE
          ? [
              `--use-file-for-fake-audio-capture=${process.env.LIVE_AUDIO_FILE}%noloop`,
            ]
          : []),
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
