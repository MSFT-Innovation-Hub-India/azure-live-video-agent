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
    const channels: MockChannel[] = [];
    const sentVideoTracks: (MediaStreamTrack | null)[] = [];
    Object.defineProperty(window, "testSentVideoTracks", {
      value: sentVideoTracks,
    });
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
          sender: {
            async replaceTrack(track: MediaStreamTrack | null) {
              sentVideoTracks.push(track);
            },
          },
        };
      }
      createDataChannel() {
        channel = new MockChannel();
        channels.push(channel);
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
    window.addEventListener("test-old-live-event", (event) => {
      if (event instanceof CustomEvent)
        channels[0]?.onmessage?.(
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
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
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

test("selects and switches cameras without interrupting microphone capture", async ({
  page,
}) => {
  await mockLive(page);
  await page.addInitScript(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    const requested: unknown[] = [];
    Object.defineProperty(window, "testCameraRequests", { value: requested });
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!constraints?.video) return capture(constraints);
      requested.push(constraints.video);
      if (Reflect.get(window, "testFailCamera"))
        throw new DOMException("Camera unavailable.", "NotFoundError");
      return capture({ video: true, audio: false });
    };
  });
  await page.goto("/#/scenarios/live-questions");
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  const choice = page.getByLabel("Camera", { exact: true });
  await choice.selectOption("environment");
  expect(
    await page.evaluate(() => Reflect.get(window, "testCameraRequests")),
  ).toHaveLength(0);
  await page.getByRole("button", { name: "Share camera", exact: true }).click();
  await expect(page.locator("#preview")).toBeVisible();
  await choice.selectOption("user");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const tracks: (MediaStreamTrack | null)[] = Reflect.get(
          window,
          "testSentVideoTracks",
        );
        return tracks.length;
      }),
    )
    .toBe(3);
  expect(
    await page.evaluate(() => {
      const requests: MediaTrackConstraints[] = Reflect.get(
        window,
        "testCameraRequests",
      );
      const tracks: (MediaStreamTrack | null)[] = Reflect.get(
        window,
        "testSentVideoTracks",
      );
      const streams: MediaStream[] = Reflect.get(window, "testCapturedMedia");
      const preview = document.querySelector<HTMLVideoElement>("#preview");
      return {
        facing: requests.map((request) => request.facingMode),
        oldStopped: tracks[0]?.readyState,
        detached: tracks[1],
        newIsPreview:
          (preview?.srcObject as MediaStream).getVideoTracks()[0] === tracks[2],
        microphone: streams[0]?.getAudioTracks()[0]?.readyState,
      };
    }),
  ).toEqual({
    facing: [{ exact: "environment" }, { exact: "user" }],
    oldStopped: "ended",
    detached: null,
    newIsPreview: true,
    microphone: "live",
  });
  await page.evaluate(() => Reflect.set(window, "testFailCamera", true));
  await choice.selectOption("environment");
  await expect(page.getByRole("alert")).toContainText(
    "Camera switch failed. Camera is off",
  );
  await expect(page.locator("#preview")).toBeHidden();
  await expect(page.locator("#connection")).toContainText("Live session");
  await expect(
    page.getByRole("button", { name: "Share camera" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "End", exact: true }).click();
});

test("releases a camera acquired after the session ends", async ({ page }) => {
  await mockLive(page);
  await page.addInitScript(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.video) {
        await new Promise<void>((resolve) =>
          Reflect.set(window, "testReleaseCamera", resolve),
        );
        return capture({ video: true });
      }
      return capture(constraints);
    };
  });
  await page.goto("/#/scenarios/live-questions");
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  await page.getByRole("button", { name: "Share camera" }).click();
  await expect
    .poll(() => page.evaluate(() => !!Reflect.get(window, "testReleaseCamera")))
    .toBe(true);
  await page.getByRole("button", { name: "End", exact: true }).click();
  await expect(page.locator("#connection")).toContainText("Session ended");
  await page.evaluate(() => Reflect.get(window, "testReleaseCamera")());
  await expect
    .poll(() =>
      page.evaluate(() => {
        const streams: MediaStream[] = Reflect.get(window, "testCapturedMedia");
        return (
          streams.length === 2 &&
          streams.every((stream) =>
            stream.getTracks().every((track) => track.readyState === "ended"),
          )
        );
      }),
    )
    .toBe(true);
  await expect(page.locator("#preview")).toBeHidden();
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
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Microphone permission denied.",
  );
  await expect(page.locator("#connection")).toContainText("Connection issue");
  await expect(
    page.getByRole("button", { name: /Start conversation/ }),
  ).toBeEnabled();
});

test("landing routes only to registered pages without starting capture", async ({
  page,
}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new Error("Capture must not start during navigation");
    };
  });
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Live questions", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Shop the look", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  await expect(page.locator(".shop-page")).toBeVisible();
  await expect(page.locator("#camera-status")).toHaveText("Camera off");
  await expect(page.locator("#camera-disclosure")).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Choose an experience" }),
  ).toBeVisible();
  await page.goForward();
  await expect(page.locator(".shop-page")).toBeVisible();
  await page.goto("/#/scenarios/live-questions");
  await expect(page.locator(".questions-page")).toBeVisible();
  await expect(page.locator("#scenario-content")).toBeHidden();
  await page.goto("/#/scenarios/not-registered");
  await expect(page.getByRole("alert")).toContainText("not available");
  await expect(
    page.getByRole("button", { name: "Live questions", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Start conversation/ }),
  ).toBeHidden();
});

test("navigation confirms, stops capture and rejects stale session events", async ({
  page,
}) => {
  await mockLive(page);
  await page.goto("/");
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  await page.getByRole("button", { name: "Share camera", exact: true }).click();
  await expect(page.locator("#preview")).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.goBack();
  await expect(page).toHaveURL(/#\/scenarios\/live-questions$/);
  await expect(page.locator(".questions-page")).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await expect(page.locator(".questions-page")).toBeVisible();
  await expect(page.locator("#preview")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await expect(
    page.getByRole("button", { name: "Shop the look", exact: true }),
  ).toBeVisible();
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
  await page
    .getByRole("button", { name: "Shop the look", exact: true })
    .click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("test-old-live-event", {
        detail: {
          type: "session.output_transcript.delta",
          event_id: "stale",
          delta: "Old scenario",
          start_ms: 0,
          end_ms: 1,
        },
      }),
    ),
  );
  await expect(page.locator("#captions")).not.toContainText("Old scenario");
  await expect(page.locator("#tool")).toContainText("No tools called yet");
});

test("waits for bounded session close before opening the landing", async ({
  page,
}) => {
  await mockLive(page);
  let releaseClose: (() => void) | undefined;
  await page.route("**/api/sessions/local-test/close", async (route) => {
    await new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    await route.fulfill({ status: 202 });
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("test-notice", {
          detail: { type: "closed", confirmed: true, message: "Closed." },
        }),
      ),
    );
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  await page.getByRole("button", { name: "Share camera", exact: true }).click();
  await expect(page.locator("#preview")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await expect.poll(() => !!releaseClose).toBe(true);
  await expect(page.locator(".questions-page")).toBeVisible();
  await expect(page.locator("#connection")).toContainText("Finishing");
  await expect(page.locator("#preview")).toBeHidden();
  await expect(page.locator("#camera-status")).toHaveText("Camera off");
  releaseClose?.();
  await expect(
    page.getByRole("button", { name: "Live questions", exact: true }),
  ).toBeVisible();
});

test("reports unconfirmed finalization when closing fails", async ({
  page,
}) => {
  await mockLive(page);
  await page.route("**/api/sessions/local-test/close", (route) =>
    route.fulfill({ status: 500, json: { error: "Close failed" } }),
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText("Live session");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await expect(page.locator("#navigation-status")).toContainText("unconfirmed");
});

test("late microphone permission is released after leaving", async ({
  page,
}) => {
  await mockLive(page);
  await page.goto("/");
  await page
    .getByRole("button", { name: "Live questions", exact: true })
    .click();
  await page.evaluate(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      await new Promise<void>((resolve) =>
        Reflect.set(window, "testReleasePermission", resolve),
      );
      return capture(constraints);
    };
  });
  await page.getByRole("button", { name: /Start conversation/ }).click();
  await expect(page.locator("#connection")).toContainText(
    "Microphone permission",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /Back to experiences/ }).click();
  await expect(
    page.getByRole("button", { name: "Shop the look", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    const release: unknown = Reflect.get(window, "testReleasePermission");
    if (typeof release === "function") release();
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const streams: unknown = Reflect.get(window, "testCapturedMedia");
        return (
          Array.isArray(streams) &&
          streams.length > 0 &&
          streams.every(
            (stream: unknown) =>
              stream instanceof MediaStream &&
              stream.getTracks().every((track) => track.readyState === "ended"),
          )
        );
      }),
    )
    .toBe(true);
});
