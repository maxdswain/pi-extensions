import { isDeepStrictEqual } from "node:util";
import { diffArrays } from "diff";
import type { Page } from "playwright-chromium";
import { type Static, Type } from "typebox";
import { MAX_BYTES, output } from "./output.ts";

export const snapshotSchema = Type.Object({
  selector: Type.Optional(Type.String({ minLength: 1 })),
  depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
  interactive: Type.Optional(Type.Boolean({ description: "Controls only" })),
  compact: Type.Optional(Type.Boolean()),
  search: Type.Optional(Type.String({ description: "Case-insensitive substring" })),
  diff: Type.Optional(Type.Boolean({ description: "Changes since last snapshot; reuse omitted view" })),
}, { additionalProperties: false });

type Options = Static<typeof snapshotSchema>;
type View = Omit<Options, "diff">;
// Playwright types ariaSnapshotJSON as Serializable. Static text children can also be strings.
type AriaNode = string | {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  cursor?: string;
  children?: AriaNode[];
  [key: string]: unknown;
};
const controls = new Set([
  "button", "checkbox", "combobox", "link", "listbox", "menuitem", "menuitemcheckbox", "menuitemradio",
  "option", "radio", "scrollbar", "searchbox", "slider", "spinbutton", "switch", "tab", "textbox", "treeitem",
]);

function render(nodes: AriaNode[], view: View) {
  const lines: string[] = [];
  const search = view.search?.toLowerCase();
  function visit(node: AriaNode, indent: string) {
    const { role, name, text, ref, cursor, children, ...attributes } =
      typeof node === "string" ? { role: "text", text: node } : node;
    const interactive = ref && (controls.has(role) || cursor === "pointer");
    const wrapper = view.compact && role === "generic" && !name && !text && !interactive;
    let childIndent = indent;
    if (!wrapper && (!view.interactive || interactive)) {
      let line = role;
      if (name) line += ` ${JSON.stringify(name)}`;
      for (const [key, value] of Object.entries(attributes)) {
        line += value === true ? ` [${key}]` : ` [${key}=${JSON.stringify(value)}]`;
      }
      if (ref && (interactive || !view.compact)) line += ` [ref=${ref}]`;
      if (text) line += `: ${JSON.stringify(text)}`;
      if (!search || line.toLowerCase().includes(search)) lines.push(`${indent}- ${line}`);
      if (!view.interactive && !search) childIndent += "  ";
    }
    for (const child of children ?? []) visit(child, childIndent);
  }
  for (const node of nodes) visit(node, "");
  return lines;
}

// Retain only the last explicit snapshot per live page. Inline includeRefs never consumes a diff.
const previous = new WeakMap<Page, { view: View; lines: string[] }>();

export async function captureSnapshot(page: Page, options: Options, signal?: AbortSignal) {
  const last = previous.get(page);
  const { diff, ...filters } = options;
  const view = diff && last && !Object.keys(filters).length
    ? last.view : { depth: 8, interactive: false, compact: false, ...filters };
  const root = view.selector ? page.locator(view.selector) : page;
  const tree = await root.ariaSnapshotJSON({ mode: "ai", depth: view.depth, signal });
  const lines = render(tree as AriaNode[], view);
  const full = lines.join("\n");
  const details = { lines: lines.length, diff: false };
  if (Buffer.byteLength(full) > MAX_BYTES * 16) {
    previous.delete(page);
    return output(`[Too large for diffs; narrow the snapshot with selector or search.]\n${full}`, details);
  }
  previous.set(page, { view, lines });
  if (!diff) return output(full || "(empty snapshot)", details);
  if (!last || !isDeepStrictEqual(view, last.view)) {
    return output(`[No matching baseline; showing current snapshot.]\n${full || "(empty snapshot)"}`, details);
  }
  const changes = diffArrays(last.lines, lines, { maxEditLength: 1000, timeout: 100 });
  if (!changes) return output(`[Too many changes; showing current snapshot.]\n${full}`, details);
  const delta = changes.flatMap((part) => part.added || part.removed
    ? part.value.map((line) => `${part.added ? "+" : "-"} ${line}`) : []);
  return output(delta.join("\n") || "(no changes)", { ...details, diff: true, changedLines: delta.length });
}
