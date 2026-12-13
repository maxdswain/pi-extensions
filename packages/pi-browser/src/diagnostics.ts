import { setTimeout as delay } from "node:timers/promises";
import type { Page, Request, Response } from "playwright-chromium";
import { type Static, Type } from "typebox";
import { clip, MAX_BYTES, output } from "./output.ts";

const MAX_EVENTS = 1_000;
const MAX_ROWS = 50;
const BODY_PREVIEW_BYTES = 8 * 1024;
export const logsSchema = Type.Object({
  source: Type.Optional(Type.Enum(["console", "network", "all"], { type: "string", default: "all" })),
  errorsOnly: Type.Optional(Type.Boolean()),
  filter: Type.Optional(Type.String({ description: "Message, location or URL substring" })),
  sinceId: Type.Optional(Type.Integer({ minimum: 0 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_ROWS })),
  clear: Type.Optional(Type.Boolean({ description: "Clear entire source after reading" })),
  requestId: Type.Optional(Type.Integer({ minimum: 1 })),
  urlFilter: Type.Optional(Type.String()),
  status: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
  resourceType: Type.Optional(Type.String()),
  failedOnly: Type.Optional(Type.Boolean({ description: "Failed requests only" })),
  verbose: Type.Optional(Type.Boolean({ description: "Show common headers" })),
  includeHeaders: Type.Optional(Type.Array(Type.String())),
  includeBody: Type.Optional(Type.Boolean({ description: "Preview response for requestId", default: true })),
}, { additionalProperties: false });

type LogParams = Static<typeof logsSchema>;
type LogEntry = ConsoleEntry | NetworkEntry;
type EventBase = { id: number; ts: number };
type Activity = {
  consoleErrors: number;
  requests: number;
  pending: number;
  failedRequests: number;
  recent: NetworkEntry[];
};
type ConsoleEntry = EventBase & { source: "console"; type: string; text: string; location?: string };
type NetworkEntry = EventBase & {
  source: "network";
  method: string;
  url: string;
  resourceType: string;
  status?: number;
  statusText?: string;
  failure?: string;
  durationMs: number;
  request: Request;
  response: Response | null;
};

function isError(entry: LogEntry) {
  return entry.source === "console"
    ? entry.type === "error" || entry.type === "pageerror"
    : !!entry.failure || (entry.status ?? 0) >= 400;
}

function matches(entry: LogEntry, params: LogParams): boolean {
  if (entry.id <= (params.sinceId ?? 0) || (params.errorsOnly && !isError(entry))) return false;
  const { filter, urlFilter, status, resourceType, failedOnly } = params;
  if (entry.source === "console") {
    if (urlFilter || status !== undefined || resourceType || failedOnly) return false;
    return !filter || entry.text.includes(filter) || !!entry.location?.includes(filter);
  }
  return (!filter || entry.url.includes(filter)) && (!urlFilter || entry.url.includes(urlFilter)) &&
    (status === undefined || entry.status === status) && (!resourceType || entry.resourceType === resourceType) &&
    (!failedOnly || isError(entry));
}

function requestLine(entry: NetworkEntry) {
  const { id, status, method, url, durationMs, failure } = entry;
  return `#${id} ${status ?? "ERR"} ${method} ${url} ${durationMs}ms${failure ? ` (${failure})` : ""}`;
}

// Keep Playwright handles private. Only explicitly requested headers enter Pi's transcript.
function renderRequest(entry: NetworkEntry, params: LogParams) {
  const { request, response, ...info } = entry;
  const lines = [requestLine(entry)];
  if (!params.verbose && !params.includeHeaders?.length) return { text: lines[0], data: info };
  const names = new Set([
    "content-type", "x-client-info", "accept-profile", "content-profile", "prefer",
    "location", "www-authenticate", "retry-after", "origin",
    ...(params.includeHeaders ?? []).map((name) => name.toLowerCase()),
  ]);
  function select(headers: Record<string, string>, direction: string) {
    const selected: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (!names.has(name.toLowerCase())) continue;
      selected[name] = clip(value, 512);
      lines.push(`  ${direction} ${name}: ${selected[name]}`);
    }
    return selected;
  }
  const requestHeaders = select(request.headers(), "→");
  const responseHeaders = select(response?.headers() ?? {}, "←");
  return { text: lines.join("\n"), data: { ...info, requestHeaders, responseHeaders } };
}

async function bodyPreview({ request, response, failure }: NetworkEntry) {
  if (!response || failure) return "[no response body]";
  const mime = response.headers()["content-type"]?.split(";")[0] ?? "";
  if (!/^(text\/|application\/(?:[\w.-]+\+)?(?:json|xml|javascript)$)/i.test(mime)) {
    return "[binary or unknown content type omitted]";
  }
  try {
    // Playwright reads the whole body at once. Avoid fetching large transfers just to preview them.
    if ((await request.sizes()).responseBodySize > 1_048_576) return "[body over 1 MiB omitted]";
    const body = await response.body();
    // Decode just enough for clip() to detect overflow, even at a UTF-8 boundary.
    return clip(body.toString("utf8", 0, BODY_PREVIEW_BYTES + 4), BODY_PREVIEW_BYTES);
  } catch {
    return "[body no longer available]";
  }
}

// Paginate by both entries and bytes. A clipped row still advances the cursor.
function list(buffer: readonly LogEntry[], params: LogParams) {
  const filtered = buffer.filter((entry) => matches(entry, params));
  const offset = params.offset ?? 0;
  const limit = Math.min(params.limit ?? MAX_ROWS, MAX_ROWS);
  const lines: string[] = [];
  const entries: (Pick<LogEntry, "id" | "ts" | "source"> & { truncated?: boolean })[] = [];
  let remaining = MAX_BYTES - 256; // metadata and continuation notice
  for (const item of filtered.slice(offset, offset + limit)) {
    const row = item.source === "network" ? renderRequest(item, params) : {
      text: `#${item.id} ${item.type}: ${item.text}${item.location ? ` @ ${item.location}` : ""}`,
      data: item,
    };
    const text = `${new Date(item.ts).toISOString()} ${item.source.toUpperCase()} ${row.text}`;
    const data = row.data;
    const size = Math.max(Buffer.byteLength(text), Buffer.byteLength(JSON.stringify(data))) + 1;
    if (size > remaining) {
      if (!entries.length) {
        lines.push(clip(text, remaining));
        entries.push({ id: item.id, ts: item.ts, source: item.source, truncated: true });
      }
      break;
    }
    lines.push(text);
    entries.push(data);
    remaining -= size;
  }
  const end = offset + entries.length;
  const total = filtered.length;
  const nextOffset = !params.clear && end < total ? end : undefined;
  if (!lines.length) lines.push("(empty)");
  if (params.clear) {
    lines.push(`[Cleared ${params.source ?? "all"} logs; showing ${entries.length} of ${total} matching entries.]`);
  } else if (nextOffset !== undefined) {
    lines.push(`[Showing ${offset + 1}–${end} of ${total}; use offset=${nextOffset} to continue.]`);
  }
  return output(lines.join("\n"), { entries, total, nextOffset });
}

export class Diagnostics {
  private readonly console: ConsoleEntry[] = [];
  private readonly network: NetworkEntry[] = [];
  // One cursor orders simultaneous events and supports paging across both buffers.
  private lastId = 0;
  private activity?: Activity;

  attach(page: Page) {
    const log = (type: string, text: string, location?: string) => {
      const entry: ConsoleEntry = {
        source: "console", id: ++this.lastId, ts: Date.now(), type, text: clip(text), location,
      };
      if (this.activity && isError(entry)) this.activity.consoleErrors++;
      this.console.push(entry);
      if (this.console.length > MAX_EVENTS) this.console.shift();
    };
    page.on("console", (msg) => {
      const loc = msg.location();
      log(msg.type(), msg.text(), loc.url ? `${clip(loc.url, 1024)}:${loc.lineNumber}` : undefined);
    });
    page.on("pageerror", (err) => log("pageerror", `${err.name}: ${err.message}`));

    // Attribute late completions to the action that started the request, not the current one.
    const starts = new WeakMap<Request, { ts: number; activity?: Activity }>();
    page.on("request", (request) => {
      const activity = this.activity;
      starts.set(request, { ts: Date.now(), activity });
      if (activity) {
        activity.requests++;
        activity.pending++;
      }
    });
    const record = (request: Request) => {
      const response = request.existingResponse();
      const start = starts.get(request);
      starts.delete(request);
      const ts = Date.now();
      const { responseEnd } = request.timing();
      const entry: NetworkEntry = {
        source: "network", id: ++this.lastId, ts, request, response,
        method: request.method(), url: clip(request.url(), 4096), resourceType: request.resourceType(),
        status: response?.status(), statusText: response?.statusText(), failure: request.failure()?.errorText,
        durationMs: Math.max(0, Math.round(responseEnd >= 0 ? responseEnd : ts - (start?.ts ?? ts))),
      };
      const activity = start?.activity;
      if (activity && activity === this.activity) {
        activity.pending--;
        if (isError(entry)) {
          activity.failedRequests++;
          activity.recent.push(entry);
          if (activity.recent.length > 3) activity.recent.shift();
        }
      }
      this.network.push(entry);
      if (this.network.length > MAX_EVENTS) this.network.shift();
    };
    page.on("requestfinished", record);
    page.on("requestfailed", record);
  }

  // Each navigation or batch gets its own window, independent of log reads and eviction.
  startSummary() {
    const activity: Activity = { consoleErrors: 0, requests: 0, pending: 0, failedRequests: 0, recent: [] };
    this.activity = activity;
    return async () => {
      // Let click-triggered fetch events arrive, but don't wait for long polls or network idle.
      const deadline = Date.now() + 250;
      do {
        await delay(25);
      } while (activity.pending && Date.now() < deadline);
      this.activity = undefined;
      const { consoleErrors, requests, pending, failedRequests, recent } = activity;
      const text = [
        `Console errors: ${consoleErrors} | Network: ${requests} requests, ${failedRequests} failed, ${pending} pending`,
        ...recent.map((entry) => clip(requestLine(entry), 300)),
      ].join("\n");
      return { text, data: { consoleErrors, requests, pending, failedRequests, failedIds: recent.map((e) => e.id) } };
    };
  }

  async read(params: LogParams) {
    const { source = "all", requestId, clear } = params;
    if (requestId !== undefined) {
      if (source === "console") return output("requestId requires network or all logs.", {}, true);
      if (clear) return output("Use clear only when listing requests.", {}, true);
      const entry = this.network.find((e) => e.id === requestId);
      if (!entry) return output(`Request #${requestId} not found; it may have expired or been cleared.`, {}, true);
      const { text, data } = renderRequest(entry, params);
      const body = params.includeBody === false ? undefined : await bodyPreview(entry);
      const description = `${text}\nResource: ${entry.resourceType} ${entry.statusText ?? ""}`;
      return output(body === undefined ? description : `${description}\nResponse:\n${body}`, { ...data, body });
    }
    const buffer = source === "all" ? [...this.console, ...this.network].sort((a, b) => a.id - b.id) : this[source];
    const result = list(buffer, params);
    if (clear && source !== "network") this.console.length = 0;
    if (clear && source !== "console") this.network.length = 0;
    return result;
  }
}
