import { DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";

// A predictable UTF-8 budget (~4k tokens of typical English), independent of provider.
export const MAX_BYTES = 16_000;
export const ACTION_MS = 10_000;
export const NAVIGATION_MS = 30_000;
const MARKER = "… [truncated]";

export function clip(text: string, bytes = MAX_BYTES): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  const prefix = Buffer.from(text.slice(0, bytes)).subarray(0, bytes - Buffer.byteLength(MARKER));
  return prefix.toString("utf8").replace(/\uFFFD$/, "") + MARKER;
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Pi persists details separately. Don't store the full value behind a truncated preview.
export function output(text: string, details: Record<string, unknown> = {}, isError = false) {
  // Clip oversized single lines before Pi's whole-line truncation.
  const head = truncateHead(clip(text), { maxLines: DEFAULT_MAX_LINES, maxBytes: MAX_BYTES });
  const preview = head.truncated ? clip(head.content + MARKER) : head.content;
  const metadata = preview === text ? details : { ...details, truncated: true };
  return {
    content: [{ type: "text" as const, text: preview }],
    details: Buffer.byteLength(JSON.stringify(metadata)) > MAX_BYTES ? { truncated: true } : metadata,
    ...(isError && { isError: true }),
  };
}
