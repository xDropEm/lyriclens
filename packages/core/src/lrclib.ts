/**
 * Minimal LRCLIB API client (https://lrclib.net/docs). No API key needed.
 *
 * The HTTP function is injected so the desktop app can pass Tauri's
 * `@tauri-apps/plugin-http` fetch, the extension can pass `fetch`, and tests can pass a mock.
 */
import type { LrclibTrack } from "./match.js";

export const LRCLIB_BASE_URL = "https://lrclib.net/api";
export const LRCLIB_USER_AGENT = "LyricLens/0.1 (https://github.com/xDropEm/lyriclens)";
export const LRCLIB_TIMEOUT_MS = 8_000;

/**
 * Request options the client passes to `fetch`. At runtime an `AbortSignal` is also
 * attached as `signal` when `AbortController` exists, so timed-out requests are aborted;
 * it is left out of the type so the standard `fetch` and Tauri's http `fetch` (which take
 * a DOM `AbortSignal`) stay assignable to {@link FetchLike} without DOM types in core.
 */
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
}

/** Structural subset of `AbortSignal` (core has no DOM types). */
export interface AbortSignalLike {
  readonly aborted: boolean;
}

/** Structural subset of `Response` used by the client. */
export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/** A `fetch`-compatible function: `fetch`, Tauri's plugin-http `fetch`, or a test mock. */
export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponse>;

export type LrclibErrorKind = "http" | "timeout" | "network" | "invalid-response";

export class LrclibError extends Error {
  override readonly name = "LrclibError";
  constructor(
    readonly kind: LrclibErrorKind,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface GetParams {
  trackName: string;
  artistName: string;
  albumName?: string;
  durationSec?: number;
}

export type SearchParams = { q: string } | { trackName: string; artistName?: string };

export interface LrclibClient {
  get(params: GetParams): Promise<LrclibTrack | null>;
  search(params: SearchParams): Promise<LrclibTrack[]>;
  getById(id: number): Promise<LrclibTrack | null>;
}

export interface LrclibClientOptions {
  fetch: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
  userAgent?: string;
}

// `setTimeout` / `AbortController` exist in every runtime we target, but core compiles
// without DOM or Node types, so reach them through a typed view of globalThis.
interface TimerGlobals {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  AbortController?: new () => { readonly signal: AbortSignalLike; abort(): void };
}
const timers = globalThis as unknown as TimerGlobals;

export function createLrclibClient(options: LrclibClientOptions): LrclibClient {
  const baseUrl = (options.baseUrl ?? LRCLIB_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? LRCLIB_TIMEOUT_MS;
  const headers = {
    "User-Agent": options.userAgent ?? LRCLIB_USER_AGENT,
    Accept: "application/json",
  };

  /** Performs a GET; resolves to parsed JSON, or null on 404. */
  async function request(
    path: string,
    query?: Record<string, string | undefined>,
  ): Promise<unknown> {
    const url = `${baseUrl}${path}${toQueryString(query)}`;
    const controller = timers.AbortController ? new timers.AbortController() : undefined;
    let timedOut = false;
    let handle: unknown;
    const timeout = new Promise<never>((_, reject) => {
      handle = timers.setTimeout(() => {
        timedOut = true;
        controller?.abort();
        reject(new LrclibError("timeout", `LRCLIB request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      const init: FetchInit & { signal?: AbortSignalLike } = { method: "GET", headers };
      if (controller) init.signal = controller.signal;
      let response: FetchResponse;
      try {
        response = await Promise.race([options.fetch(url, init), timeout]);
      } catch (err) {
        if (err instanceof LrclibError) throw err;
        if (timedOut)
          throw new LrclibError("timeout", `LRCLIB request timed out after ${timeoutMs}ms`);
        throw new LrclibError("network", `LRCLIB request failed: ${describe(err)}`, undefined, {
          cause: err,
        });
      }

      if (response.status === 404) return null;
      if (!response.ok) {
        throw new LrclibError(
          "http",
          `LRCLIB responded with HTTP ${response.status}`,
          response.status,
        );
      }
      try {
        return await Promise.race([response.json(), timeout]);
      } catch (err) {
        if (err instanceof LrclibError) throw err;
        throw new LrclibError("invalid-response", "LRCLIB returned invalid JSON", response.status, {
          cause: err,
        });
      }
    } finally {
      timers.clearTimeout(handle);
    }
  }

  return {
    async get(params) {
      const body = await request("/get", {
        track_name: params.trackName,
        artist_name: params.artistName,
        album_name: params.albumName,
        duration:
          params.durationSec === undefined ? undefined : String(Math.round(params.durationSec)),
      });
      return body === null ? null : parseTrack(body);
    },

    async search(params) {
      const query =
        "q" in params
          ? { q: params.q }
          : { track_name: params.trackName, artist_name: params.artistName };
      const body = await request("/search", query);
      if (body === null) return [];
      if (!Array.isArray(body))
        throw new LrclibError("invalid-response", "LRCLIB search did not return an array");
      return body.map(parseTrack);
    },

    async getById(id) {
      if (!Number.isInteger(id) || id <= 0) throw new RangeError(`Invalid LRCLIB id: ${id}`);
      const body = await request(`/get/${id}`);
      return body === null ? null : parseTrack(body);
    },
  };
}

function toQueryString(query?: Record<string, string | undefined>): string {
  if (!query) return "";
  const pairs = Object.entries(query)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return pairs.length === 0 ? "" : `?${pairs.join("&")}`;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** Validates and narrows an LRCLIB track object. */
export function parseTrack(value: unknown): LrclibTrack {
  if (
    !isRecord(value) ||
    typeof value["id"] !== "number" ||
    typeof value["trackName"] !== "string"
  ) {
    throw new LrclibError("invalid-response", "LRCLIB returned an unexpected track shape");
  }
  return {
    id: value["id"],
    trackName: value["trackName"],
    artistName: typeof value["artistName"] === "string" ? value["artistName"] : "",
    albumName: typeof value["albumName"] === "string" ? value["albumName"] : "",
    duration: typeof value["duration"] === "number" ? value["duration"] : 0,
    instrumental: value["instrumental"] === true,
    plainLyrics: stringOrNull(value["plainLyrics"]),
    syncedLyrics: stringOrNull(value["syncedLyrics"]),
  };
}
