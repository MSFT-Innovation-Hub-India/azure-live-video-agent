import { expect, test, type Page } from "@playwright/test";

async function mockLive(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const captured: MediaStream[] = [];
    const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await capture(constraints);
      captured.push(stream);
      return stream;
    };
    Object.defineProperty(window, "testCapturedMedia", { value: captured });
    class MockChannel {
      readyState = "open";
      onmessage?: (event: MessageEvent<string>) => void;
      onclose?: () => void;
      onerror?: () => void;
      send() {}
      close() {
        this.readyState = "closed";
        this.onclose?.();
      }
    }
    let channel: MockChannel;
    class MockPeer extends EventTarget {
      iceGatheringState = "complete";
      connectionState = "connected";
      localDescription = {
        type: "offer",
        sdp: "v=0\r\nm=audio\r\nm=video\r\n",
      };
      ontrack?: () => void;
      onconnectionstatechange?: () => void;
      addTrack() {}
      addTransceiver() {
        return {
          setCodecPreferences() {},
          sender: { async replaceTrack() {} },
        };
      }
      createDataChannel() {
        channel = new MockChannel();
        return channel;
      }
      async createOffer() {
        return this.localDescription;
      }
      async setLocalDescription() {}
      async setRemoteDescription() {
        channel.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({ type: "session.started" }),
          }),
        );
      }
      close() {
        this.connectionState = "closed";
      }
    }
    class MockEvents {
      onmessage?: (event: MessageEvent<string>) => void;
      onerror?: () => void;
      constructor() {
        window.addEventListener("test-notice", (event) => {
          if (event instanceof CustomEvent)
            this.onmessage?.(
              new MessageEvent("message", {
                data: JSON.stringify(event.detail),
              }),
            );
        });
      }
      close() {}
    }
    Object.defineProperty(window, "RTCPeerConnection", { value: MockPeer });
    Object.defineProperty(window, "EventSource", { value: MockEvents });
    window.addEventListener("test-live-event", (event) => {
      if (event instanceof CustomEvent)
        channel.onmessage?.(
          new MessageEvent("message", { data: JSON.stringify(event.detail) }),
        );
    });
  });
  await page.route("**/api/sessions", (route) =>
    route.fulfill({ status: 201, json: { id: "local-test", sdp: "answer" } }),
  );
  await page.route("**/api/sessions/local-test/close", async (route) => {
    await route.fulfill({ status: 202 });
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("test-notice", {
          detail: { type: "closed", confirmed: true, message: "Closed." },
        }),
      ),
    );
  });
}

test("supports camera opt-in, duplex captions, tools, mute and clean stop", async ({
  page,
}) => {
  await mockLive(page);
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: /Start conversation/ }),
  ).toBeEnabled();
  await expect(page.locator("#camera-status")).toHaveText("Camera off");
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  await page.getByRole("button", { name: "Share camera", exact: true }).click();
  await expect(page.locator("#preview")).toBeVisible();
  await expect(page.locator("#preview")).toHaveJSProperty("muted", true);
  await page.getByRole("button", { name: "Mute mic", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Unmute mic" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => {
    for (const detail of [
      {
        type: "session.input_transcript.delta",
        event_id: "1",
        delta: "What is",
        start_ms: 100,
        end_ms: 200,
      },
      {
        type: "session.output_transcript.delta",
        event_id: "2",
        delta: "Let me check.",
        start_ms: 150,
        end_ms: 300,
      },
      {
        type: "session.input_transcript.delta",
        event_id: "3",
        delta: " the exchange rate?",
        start_ms: 200,
        end_ms: 400,
      },
    ])
      window.dispatchEvent(new CustomEvent("test-live-event", { detail }));
    window.dispatchEvent(
      new CustomEvent("test-notice", {
        detail: {
          type: "tool",
          message: "1 USD = 92.43 INR (Frankfurter reference rate, 2026-12-23)",
        },
      }),
    );
  });
  await expect(page.locator(".caption.user")).toContainText(
    "What is the exchange rate?",
  );
  await expect(page.locator(".caption.assistant")).toContainText(
    "Let me check.",
  );
  await expect(page.locator("#tool")).toContainText("1 USD = 92.43 INR");
  await page.getByRole("button", { name: "Stop camera", exact: true }).click();
  await expect(page.locator("#preview")).toBeHidden();
  await page.getByRole("button", { name: "End", exact: true }).click();
  await expect(page.locator("#connection")).toContainText("Session ended");
  await expect(page.locator("#audio")).toHaveJSProperty("srcObject", null);
  expect(
    await page.evaluate(() => {
      const streams: unknown = Reflect.get(window, "testCapturedMedia");
      return (
        Array.isArray(streams) &&
        streams.every(
          (stream: unknown) =>
            stream instanceof MediaStream &&
            stream.getTracks().every((track) => track.readyState === "ended"),
        )
      );
    }),
  ).toBe(true);
});

test("surfaces denied microphone access without pretending to connect", async ({
  page,
}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException(
        "Microphone permission denied.",
        "NotAllowedError",
      );
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Microphone permission denied.",
  );
  await expect(page.locator("#connection")).toContainText("Connection issue");
  await expect(
    page.getByRole("button", { name: /Start conversation/ }),
  ).toBeEnabled();
});
