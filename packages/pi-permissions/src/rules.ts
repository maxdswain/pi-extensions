import { homedir } from "node:os";
import { relative, resolve } from "node:path";
import { minimatch } from "minimatch";
import type { Config, Rule } from "./config.ts";
import { absolutePath, canonical, describePath } from "./paths.ts";

export interface Request {
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
  id: string;
}
export type Decision = "allow" | "deny" | "unsure";
export type RuleResult = Decision | "ask";
type Path = ReturnType<typeof describePath>;

// OpenCode whole-value wildcards cross path separators. Retry only the most
// recent star rather than compiling potentially exponential regexes.
function wildcard(pattern: string, value: string): boolean {
  let p = 0, v = 0, star = -1, start = 0;
  while (v < value.length) {
    if (pattern[p] === "*") {
      star = p++;
      start = v;
    } else if (pattern[p] === "?" || pattern[p] === value[v]) {
      p++;
      v++;
    } else if (star !== -1) {
      p = star + 1;
      v = ++start;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

function pathMatches(rule: Rule, path: Path): boolean {
  let pattern = rule.resource;
  if (rule.claudePath) {
    if (pattern.startsWith("//")) pattern = pattern.slice(1);
    else if (pattern.startsWith("/")) pattern = `.${pattern}`;
    else if (!pattern.includes("/")) pattern = `**/${pattern}`;
  }
  pattern = pattern.replace(/^(~|\$HOME)(?=\/|$)/, () => homedir().replaceAll("\\", "/"));
  const absolute = /^(\/|[A-Za-z]:\/)/.test(pattern);
  if (!absolute && path.outside && pattern.startsWith("./")) return false;
  let value = absolute || path.outside ? path.absolute : path.relative;
  pattern = pattern.replace(/^\.\//, "");
  if (process.platform === "win32") {
    pattern = pattern.toLowerCase();
    value = value.toLowerCase();
  }
  return rule.claudePath
    ? minimatch(value, pattern, { dot: true, nonegate: true, nocomment: true, noext: true, nobrace: true })
    : wildcard(pattern, value);
}

function combine(results: RuleResult[]): RuleResult {
  for (const decision of ["deny", "ask", "unsure"] as const) if (results.includes(decision)) return decision;
  return "allow";
}

function matchesAction(rule: Rule, actions: string[]) {
  return actions.some((action) => wildcard(rule.action, action));
}

function check(config: Config, actions: string[], resource: string, path?: Path, boundary = false): RuleResult {
  const shell = actions.includes("shell");
  function matchesValue(pattern: string, value: string) {
    if (actions.includes("powershell")) {
      pattern = pattern.toLowerCase();
      value = value.toLowerCase();
    }
    return wildcard(pattern, value) || (shell && pattern.endsWith(" *") && wildcard(pattern.slice(0, -2), value));
  }
  function matches(rule: Rule) {
    if (!matchesAction(rule, actions)) return false;
    return path ? pathMatches(rule, path) : matchesValue(rule.resource, resource);
  }
  if (config.guardrails?.some(matches)) return "deny";
  for (const action of actions) {
    const policy = config.policies?.findLast((item) => matchesValue(item.resource, `${action}:${resource}`));
    if (policy?.effect === "deny") return "deny";
  }
  // A boundary can veto a grant but cannot itself authorize a tool. A general
  // tool wildcard must not overwrite an explicit path or external_directory gate.
  return config.permissions.findLast((rule) => (!boundary || rule.action === actions[0]) && matches(rule))?.effect
    ?? (boundary ? "allow" : "unsure");
}

function fileChecks(config: Config, request: Request, raw: string, actions: string[], configFile?: string) {
  const { cwd, tool } = request;
  // Shell operands are literal filenames, not Pi's @-prefixed file references.
  const path = actions.length ? absolutePath(raw, cwd, tool === "read") : resolve(cwd, raw);
  const target = canonical(path);
  if (configFile && actions.includes("edit") &&
    (!relative(configFile, path) || !relative(canonical(configFile), target))) return "deny";
  const paths = [describePath(path, cwd), describePath(target, canonical(cwd))];
  const results: RuleResult[] = [];
  for (const item of paths) {
    const resource = item.outside ? item.absolute : item.relative;
    if (actions.length) results.push(check(config, actions, resource, item));
    results.push(check(config, ["path"], resource, item, true));
    if (item.outside) results.push(check(config, ["external_directory"], item.absolute, item, true));
  }
  return combine(results);
}

// Only grant automatically on a small, literal shell grammar. Do not guess
// at expansion, redirects, quoting, interpreters, or commands behind wrappers.
const wrapper = /^(?:env|sudo|doas|command|exec|eval|source|\.|xargs|find|sh|bash|zsh|dash|pwsh|powershell|cmd|invoke-expression|iex|time|nohup|timeout|nice|builtin|cd)$/i;
function shellChecks(config: Config, request: Request, command: string): RuleResult {
  const actions = [request.tool, "shell"];
  const rules = [...config.permissions, ...(config.guardrails ?? [])];
  const boundaries = ["path", "external_directory"];
  const policyDenies = (names: string[]) => config.policies?.some(({ effect, resource }) => {
    const [action = ""] = resource.split(":", 1);
    return effect === "deny" && (!resource.includes(":") || names.some((name) => wildcard(action, name)));
  });
  const checkPaths = config.permissions.some((rule) => boundaries.includes(rule.action)) ||
    config.guardrails?.some((rule) => matchesAction(rule, boundaries)) || policyDenies(boundaries);
  const results: RuleResult[] = [];
  for (const raw of command.split(/&&|\|\||[;|\n]/)) {
    const part = raw.replace(/[ \t]+/g, " ").replace(/^ | $/g, "");
    const words = part.split(" ");
    const [executable = "", ...operands] = words;
    // A shell resolves symlinks before '..', unlike path.resolve(). Do not guess the destination.
    const opaque = !/^[\w./:@%+,-][\w./:@%+,= -]*$/.test(part) || executable.includes("=") ||
      executable.includes("/") || wrapper.test(executable) || /\/\.\.(?:\/| |$)/.test(part);
    const decision = check(config, actions, part);
    results.push(decision);
    if (opaque) {
      const affected = [...actions, ...boundaries];
      if (rules.some((rule) => rule.effect === "deny" && matchesAction(rule, affected)) || policyDenies(affected)) {
        return "deny";
      }
      if (decision === "allow" || checkPaths) results.push("ask");
    } else if (checkPaths) {
      // Treat literal operands as possible paths, including --option=path. This
      // cannot infer implicit file accesses made by the invoked program.
      for (const word of operands) {
        // '=' is also legal in a filename. Check the whole word as well as a possible option value.
        results.push(fileChecks(config, request, word, []));
        const equal = word.indexOf("=");
        if (equal >= 0 && equal + 1 < word.length) {
          results.push(fileChecks(config, request, word.slice(equal + 1), []));
        }
      }
    }
  }
  return combine(results);
}

export function evaluate(config: Config, request: Request, configFile?: string): RuleResult {
  const { tool, input } = request;
  if (tool === "bash" || tool === "powershell") {
    if (typeof input.command !== "string") return "deny";
    return shellChecks(config, request, input.command);
  }
  const actions = tool === "write" ? ["write", "edit"] : [tool];
  const path = input.path ?? input.file_path ?? (["grep", "find", "ls"].includes(tool) ? "." : undefined);
  if (typeof path === "string") return fileChecks(config, request, path, actions, configFile);
  if (path !== undefined || ["read", "edit", "write"].includes(tool)) return "deny";
  return check(config, actions, typeof input.url === "string" ? input.url : "");
}
