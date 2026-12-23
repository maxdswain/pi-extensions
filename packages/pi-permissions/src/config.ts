import { lstatSync, readFileSync } from "node:fs";
import { getNodeValue, type Node, parseTree, type ParseError } from "jsonc-parser";
import { Type, type Static, type TProperties } from "typebox";
import { Value } from "typebox/value";

const object = <T extends TProperties>(properties: T) => Type.Object(properties, { additionalProperties: false });
const text = Type.String({ pattern: "\\S" });
const timeoutMs = Type.Optional(Type.Integer({ minimum: 1, maximum: 2_147_483_647 }));
const deny = Type.Literal("deny");
const rule = object({
  action: text, resource: text,
  effect: Type.Union([Type.Literal("allow"), Type.Literal("ask"), deny]),
});
const entries = Type.Optional(Type.Array(text));
const claude = object({ allow: entries, ask: entries, deny: entries });
const provider = { provider: text, model: text, policies: Type.Array(text, { minItems: 1 }), timeoutMs };
const remote = { url: text, tokenEnv: Type.Optional(text), timeoutMs };
const schema = object({
  $schema: Type.Optional(text),
  permissions: Type.Optional(Type.Union([Type.Array(rule), claude])),
  guardrails: Type.Optional(Type.Array(object({ action: text, resource: text, effect: deny }))),
  policies: Type.Optional(Type.Array(object({
    action: Type.Literal("tool.use"), resource: text, effect: Type.Union([Type.Literal("allow"), deny]),
  }))),
  judge: Type.Optional(Type.Union([
    object({
      ...provider, type: Type.Literal("classifier"),
      baseUrl: Type.Optional(text), base_url: Type.Optional(text),
      minConfidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    }),
    object({ ...provider, type: Type.Literal("chat") }),
  ])),
  approval: Type.Optional(Type.Union([
    object({ type: Type.Literal("human"), timeoutMs }),
    object({ type: Type.Literal("acp"), ...remote, sessionId: text }),
    object({ type: Type.Literal("a2a"), ...remote }),
  ])),
});

export type Rule = Static<typeof rule> & { claudePath?: boolean };
export type Config = Omit<Static<typeof schema>, "permissions"> & { permissions: Rule[] };

// Claude evaluates deny before ask before allow. Reverse the groups for last-match evaluation.
function claudeRules(groups: Static<typeof claude>): Rule[] {
  const rules: Rule[] = [];
  for (const effect of ["allow", "ask", "deny"] as const) {
    for (const entry of groups[effect] ?? []) {
      const match = /^(Bash|PowerShell|Read|Edit|Write|mcp__[\w*-]+)(?:\((.+)\))?$/.exec(entry);
      if (!match?.[1]) throw new Error("Unsupported Claude permission");
      const name = match[1];
      const pattern = match[2] ?? "*";
      const action = name.startsWith("mcp__") ? name : name.toLowerCase();
      if (action.startsWith("mcp__")) {
        if (match[2]) throw new Error("MCP rules must name tools");
        rules.push({ action: action.split("__").length === 2 ? `${action}__*` : action, resource: "*", effect });
      } else if (action === "bash" || action === "powershell") {
        rules.push({ action, resource: pattern.replace(/:\*$/, " *"), effect });
      } else {
        rules.push({ action, resource: pattern, effect, claudePath: pattern !== "*" });
      }
    }
  }
  return rules;
}

// JSON.parse silently replaces earlier duplicate keys, including entire guardrail lists.
function checkKeys(node: Node) {
  const keys = new Set<string>();
  for (const child of node.children ?? []) {
    if (child.type === "property") {
      const key: unknown = child.children?.[0]?.value;
      if (typeof key !== "string" || keys.has(key) || key === "__proto__") {
        throw new Error("Invalid or duplicate permission key");
      }
      keys.add(key);
    }
    checkKeys(child);
  }
}

function endpoint(value: string) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
    throw new Error("Use HTTPS or loopback HTTP without embedded credentials");
  }
  return url;
}

export function parseConfig(source: string): Config {
  const errors: ParseError[] = [];
  const tree = parseTree(source, errors, { allowTrailingComma: true });
  if (!tree || errors.length) throw new Error(`Invalid permissions JSON at offset ${errors[0]?.offset ?? 0}`);
  checkKeys(tree);
  const config: unknown = getNodeValue(tree);
  if (!Value.Check(schema, config)) throw new Error("Invalid permissions schema");
  const { permissions = [], approval, judge } = config;
  if (approval && approval.type !== "human") endpoint(approval.url);
  if (judge?.type === "classifier") {
    if (judge.baseUrl && judge.base_url) throw new Error("Specify only one judge base URL");
    const baseUrl = judge.baseUrl ?? judge.base_url;
    if (baseUrl) {
      if (judge.provider !== "openai" && judge.provider !== "typesafe") {
        throw new Error("Judge base URL overrides require OpenAI or TypeSafe");
      }
      const url = endpoint(baseUrl);
      if (/[?#]/.test(url.href)) throw new Error("Judge base URL cannot contain a query or fragment");
      judge.baseUrl = url.href.replace(/\/+$/, "");
      delete judge.base_url;
    }
  }
  return { ...config, permissions: Array.isArray(permissions) ? permissions : claudeRules(permissions) };
}

export function loadConfig(file: string): Config {
  if (!lstatSync(file, { throwIfNoEntry: false })) return { permissions: [] };
  return parseConfig(readFileSync(file, "utf8"));
}
