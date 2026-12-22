import { expect, test } from "@playwright/test";

test("Azure WebRTC media and trusted Bengaluru function round trip", async ({
  page,
}) => {
  await page.addInitScript((injectQuestion: boolean) => {
    const peers: RTCPeerConnection[] = [];
    const capture = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!constraints?.video) return capture(constraints);
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 540;
      const drawing = canvas.getContext("2d");
      if (!drawing)
        throw new Error("Cannot create the synthetic video fixture.");
      const draw = () => {
        drawing.fillStyle = "#ffffff";
        drawing.fillRect(0, 0, canvas.width, canvas.height);
        drawing.fillStyle = "#122c47";
        drawing.font = "bold 120px sans-serif";
        drawing.textAlign = "center";
        drawing.fillText("ORCHID", 480, 290);
        drawing.font = "20px sans-serif";
        drawing.fillText(String(Date.now()), 480, 470);
      };
      draw();
      const timer = setInterval(draw, 100);
      const stream = canvas.captureStream(10);
      stream
        .getVideoTracks()[0]
        ?.addEventListener("ended", () => clearInterval(timer));
      return stream;
    };
    const NativePeer = RTCPeerConnection;
    class ObservedPeer extends NativePeer {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        peers.push(this);
      }
      override createDataChannel(
        label: string,
        options?: RTCDataChannelInit,
      ): RTCDataChannel {
        const channel = super.createDataChannel(label, options);
        window.addEventListener(
          "live-test-vision-question",
          () => {
            channel.send(
              JSON.stringify({
                type: "session.instructions.append",
                delegation_id: null,
                content:
                  "The caller asks: what is the single large word currently visible in the shared live camera? Look at the new frames and read the word aloud now.",
              }),
            );
          },
          { once: true },
        );
        let asked = false;
        channel.addEventListener("message", (event: MessageEvent<string>) => {
          const value: unknown = JSON.parse(event.data);
          if (
            injectQuestion &&
            !asked &&
            typeof value === "object" &&
            value !== null &&
            "type" in value &&
            value.type === "session.started"
          ) {
            asked = true;
            // Ask the Live frontend to delegate, rather than bypassing it with a standalone backend request.
            setTimeout(() => {
              if (channel.readyState !== "open") return;
              channel.send(
                JSON.stringify({
                  type: "session.instructions.append",
                  delegation_id: null,
                  content:
                    "The caller asks: what is the temperature in Bengaluru? Delegate to the backend for its temperature tool now, then report the returned reading aloud.",
                }),
              );
            }, 2000);
          }
        });
        return channel;
      }
    }
    Object.defineProperty(window, "RTCPeerConnection", { value: ObservedPeer });
    Object.defineProperty(window, "liveTestPeers", { value: peers });
  }, !process.env.LIVE_AUDIO_FILE);
  await page.goto("/");
  await page.getByRole("button", { name: /Start conversation/ }).click();
  try {
    await expect(page.locator("#connection")).toHaveAttribute(
      "data-state",
      /active|failed/,
      { timeout: 60000 },
    );
    expect(
      await page.locator("#connection").getAttribute("data-state"),
      (await page.locator("#status").textContent()) ?? "",
    ).toBe("active");
    await page
      .getByRole("button", { name: "Share camera", exact: true })
      .click();
    await expect(page.locator("#camera-status")).toHaveText("Sharing camera");
    await expect(page.locator("#preview")).toBeVisible();
    await expect(page.locator("#tool")).toContainText("21 degrees Celsius", {
      timeout: 30000,
    });
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const peers: unknown = Reflect.get(window, "liveTestPeers");
            if (
              !Array.isArray(peers) ||
              !(peers[0] instanceof RTCPeerConnection)
            )
              return [];
            const reports = await peers[0].getStats();
            const media: string[] = [];
            reports.forEach((value: RTCStats) => {
              if (
                "bytesSent" in value &&
                typeof value.bytesSent === "number" &&
                value.bytesSent > 0 &&
                "kind" in value
              )
                media.push(`out-${value.kind}`);
              if (
                "bytesReceived" in value &&
                typeof value.bytesReceived === "number" &&
                value.bytesReceived > 0 &&
                "kind" in value
              )
                media.push(`in-${value.kind}`);
            });
            return [...new Set(media)].sort();
          }),
        { timeout: 30000 },
      )
      .toEqual(expect.arrayContaining(["out-audio", "out-video", "in-audio"]));
    await expect(page.locator("#captions")).toContainText(/21|twenty.one/i, {
      timeout: 20000,
    });
    await page.evaluate(() =>
      window.dispatchEvent(new Event("live-test-vision-question")),
    );
    await expect(page.locator("#captions")).toContainText(/ORCHID/i, {
      timeout: 20000,
    });
  } finally {
    console.log(
      "Negotiated media:",
      JSON.stringify(
        await page.evaluate(async () => {
          const peers: unknown = Reflect.get(window, "liveTestPeers");
          if (!Array.isArray(peers) || !(peers[0] instanceof RTCPeerConnection))
            return [];
          const pc = peers[0];
          return Promise.all(
            pc.getTransceivers().map(async (transceiver) => {
              const stats: Record<string, unknown>[] = [];
              (await transceiver.sender.getStats()).forEach(
                (report: RTCStats) => {
                  if (report.type === "outbound-rtp") {
                    const fields: Record<string, unknown> = {};
                    for (const key of [
                      "type",
                      "kind",
                      "bytesSent",
                      "framesEncoded",
                      "packetsSent",
                      "codecId",
                    ]) {
                      fields[key] = Reflect.get(report, key);
                    }
                    stats.push(fields);
                  }
                },
              );
              return {
                kind: transceiver.sender.track?.kind,
                track: transceiver.sender.track?.readyState,
                direction: transceiver.currentDirection,
                stats,
              };
            }),
          );
        }),
      ),
    );
    if (
      await page.getByRole("button", { name: "End", exact: true }).isEnabled()
    ) {
      await page.getByRole("button", { name: "End", exact: true }).click();
      await expect(page.locator("#connection")).toContainText(
        /Session ended|Finalization unconfirmed/,
        { timeout: 20000 },
      );
    }
  }
});
