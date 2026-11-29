/**
 * Fake LyricLens browser extension, for testing the desktop WebSocket server without the
 * real extension. Node can set the Origin header that browsers set for extensions.
 *
 *   pnpm --filter @lyriclens/desktop fake-extension [options]
 *
 * Options:
 *   --origin <origin>     default chrome-extension://lyriclensfakeextensiondev
 *   --seconds <n>         seconds of "playing" updates (4 Hz) before pausing, default 10
 *   --pause <n>           seconds of "paused" updates (1 Hz), default 4
 *   --bad-frames          also send an oversize frame and an invalid-JSON frame
 *   --token <hex>         use this token instead of the saved one (e.g. to test rejection)
 *   --new-token           generate and save a new token (re-pairing needed)
 *
 * The token is kept in scripts/.fake-extension-token (gitignored), like the real extension
 * keeps it in its storage, so later runs reconnect without a pairing prompt.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import {
  EXTENSION_PORTS,
  MAX_FRAME_BYTES,
  PLAYBACK_HZ_PAUSED,
  PLAYBACK_HZ_PLAYING,
  PROTOCOL_VERSION,
  parseDesktopMessage,
  type Bye,
  type DesktopMessage,
  type Hello,
  type PlaybackUpdate,
} from "@lyriclens/core";

// ---------------------------------------------------------------------------
// Options

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(name);

const ORIGIN = arg("--origin") ?? "chrome-extension://lyriclensfakeextensiondev";
const PLAY_SECONDS = Number(arg("--seconds") ?? 10);
const PAUSE_SECONDS = Number(arg("--pause") ?? 4);
const TOKEN_FILE = new URL("./.fake-extension-token", import.meta.url);

function loadToken(): string {
  const override = arg("--token");
  if (override) return override;
  if (!flag("--new-token") && existsSync(TOKEN_FILE)) {
    const saved = readFileSync(TOKEN_FILE, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(saved)) return saved;
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(TOKEN_FILE, `${token}\n`);
  return token;
}

const started = Date.now();
function log(message: string): void {
  const t = ((Date.now() - started) / 1000).toFixed(2).padStart(6);
  console.log(`[${t}s] ${message}`);
}

// ---------------------------------------------------------------------------
// Connection

/** Tries each port of the range; resolves with the first open socket. */
async function connect(): Promise<{ ws: WebSocket; port: number }> {
  for (const port of EXTENSION_PORTS) {
    const result = await new Promise<WebSocket | "refused" | "rejected">((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: ORIGIN });
      ws.once("open", () => resolve(ws));
      ws.once("unexpected-response", (_req, res) => {
        log(`handshake on port ${port} rejected: HTTP ${res.statusCode}`);
        resolve("rejected");
      });
      ws.once("error", () => resolve("refused"));
    });
    if (result === "rejected") throw new Error("the server rejected this origin");
    if (result !== "refused") return { ws: result, port };
  }
  throw new Error(
    `no LyricLens server on ports ${EXTENSION_PORTS.join(", ")}. Is the app running?`,
  );
}

const queue: DesktopMessage[] = [];
const waiters: ((m: DesktopMessage) => void)[] = [];

function nextMessage(timeoutMs: number): Promise<DesktopMessage | null> {
  const queued = queue.shift();
  if (queued) return Promise.resolve(queued);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const i = waiters.indexOf(onMessage);
      if (i >= 0) waiters.splice(i, 1);
      resolve(null);
    }, timeoutMs);
    function onMessage(m: DesktopMessage) {
      clearTimeout(timer);
      resolve(m);
    }
    waiters.push(onMessage);
  });
}

function send(ws: WebSocket, value: object | string): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  ws.send(text);
}

// ---------------------------------------------------------------------------

async function main(): Promise<number> {
  const token = loadToken();
  const { ws, port } = await connect();
  log(`connected to ws://127.0.0.1:${port} as ${ORIGIN}`);

  ws.on("message", (data) => {
    const text = data.toString();
    const msg = parseDesktopMessage(text);
    log(`<- ${text}`);
    if (!msg) return;
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
    else queue.push(msg);
  });
  const closed = new Promise<void>((resolve) =>
    ws.on("close", (code, reason) => {
      log(`connection closed (${code}${reason.length ? `: ${reason.toString()}` : ""})`);
      resolve();
    }),
  );

  const hello: Hello = {
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    token,
    extVersion: "0.0.0-fake",
  };
  log(`-> hello (token ${token.slice(0, 8)}…)`);
  send(ws, hello);

  const welcome = await nextMessage(6_000);
  if (welcome?.type === "rejected" || !welcome) {
    await closed;
    return 1;
  }
  if (welcome.type === "welcome" && welcome.status === "pending") {
    log("waiting for approval: click Allow in the LyricLens main window (30 s)…");
    const decision = await nextMessage(35_000);
    if (decision?.type !== "paired") {
      await closed;
      return 1;
    }
  }
  log("paired ✓");

  if (flag("--bad-frames")) {
    log(`-> oversize frame (${MAX_FRAME_BYTES + 1000} bytes)`);
    send(ws, "x".repeat(MAX_FRAME_BYTES + 1000));
    await nextMessage(2_000);
    log("-> invalid JSON frame");
    send(ws, "{not json");
    await nextMessage(2_000);
  }

  // Simulated playback of a 3-minute video.
  let position = 12;
  let sent = 0;
  const base: Omit<PlaybackUpdate, "positionSec" | "paused" | "sentAtMs"> = {
    type: "playback",
    protocolVersion: PROTOCOL_VERSION,
    source: "extension",
    tabId: 101,
    videoId: "lyrFAKE0001",
    url: "https://www.youtube.com/watch?v=lyrFAKE0001",
    title: "The Paper Satellites - Neon Harbour (Official Video)",
    channel: "The Paper Satellites",
    durationSec: 180,
    playbackRate: 1,
    isAd: false,
  };
  const phase = async (seconds: number, paused: boolean) => {
    const hz = paused ? PLAYBACK_HZ_PAUSED : PLAYBACK_HZ_PLAYING;
    const step = 1 / hz;
    log(`${paused ? "paused" : "playing"} for ${seconds} s at ${hz} Hz`);
    for (let t = 0; t < seconds && ws.readyState === WebSocket.OPEN; t += step) {
      send(ws, { ...base, positionSec: Number(position.toFixed(3)), paused, sentAtMs: Date.now() });
      sent++;
      await sleep(step * 1000);
      if (!paused) position += step;
    }
  };
  await phase(PLAY_SECONDS, false);
  await phase(PAUSE_SECONDS, true);
  await phase(3, false);

  const bye: Bye = {
    type: "bye",
    protocolVersion: PROTOCOL_VERSION,
    reason: "fake-extension done",
  };
  log(`-> bye (sent ${sent} playback updates)`);
  send(ws, bye);
  await Promise.race([closed, sleep(2_000)]);
  ws.terminate();
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    log(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
