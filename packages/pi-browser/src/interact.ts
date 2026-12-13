import type { Page } from "playwright-chromium";
import { type Static, Type } from "typebox";
import { ACTION_MS } from "./output.ts";

export const includeRefs = Type.Optional(Type.Boolean({ description: "Append element refs" }));
const nonempty = Type.Optional(Type.String({ minLength: 1 }));
const step = Type.Object({
  action: Type.Enum(["click", "fill", "press", "hover", "select", "check", "uncheck", "scroll"], { type: "string" }),
  selector: nonempty,
  ref: nonempty,
  value: Type.Optional(Type.String()),
  key: nonempty,
  deltaX: Type.Optional(Type.Number()),
  deltaY: Type.Optional(Type.Number()),
}, { additionalProperties: false });

export const interactSchema = Type.Object({
  ...Type.Partial(step).properties,
  actions: Type.Optional(Type.Array(step, { minItems: 1, maxItems: 20 })),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: ACTION_MS })),
  includeRefs,
}, { additionalProperties: false });

type Step = Static<typeof step>;
export function actionsFor({ actions, timeoutMs, includeRefs, ...single }: Static<typeof interactSchema>): Step[] {
  if (actions?.length && !Object.keys(single).length) return actions;
  if (!actions && single.action) return [{ ...single, action: single.action }];
  throw new Error("Provide either action or a nonempty actions array.");
}

export async function interact(page: Page, step: Step, timeout = ACTION_MS, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { action, selector, ref, value, key, deltaX, deltaY } = step;
  if (selector && ref) throw new Error("Specify selector or ref, not both.");
  const target = ref ? page.getByRef(ref) : selector ? page.locator(selector) : undefined;
  const options = { timeout, signal };
  if (action === "press") {
    if (!key) throw new Error("press requires key.");
    return target ? target.press(key, options) : page.keyboard.press(key);
  }
  if (action === "scroll") {
    if (target && deltaX === undefined && deltaY === undefined) return target.scrollIntoViewIfNeeded(options);
    const delta = { left: deltaX ?? 0, top: deltaY ?? (deltaX === undefined ? 600 : 0) };
    if (target) return target.evaluate((el, by) => el.scrollBy(by), delta, options);
    return page.evaluate((by) => window.scrollBy(by), delta);
  }
  if (!target) throw new Error(`${action} requires selector or ref.`);
  if (action === "fill" || action === "select") {
    if (value === undefined) throw new Error(`${action} requires value.`);
    if (action === "fill") return target.fill(value, options);
    return target.selectOption({ value }, options);
  }
  return target[action](options);
}
