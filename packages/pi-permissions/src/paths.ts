import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Resolve the existing parent even for a new file. Never treat a dangling link or
// an inaccessible ancestor as an ordinary path that does not exist yet.
export function canonical(path: string): string {
  const rest: string[] = [];
  while (!lstatSync(path, { throwIfNoEntry: false })) {
    if (dirname(path) === path) throw new Error("Missing filesystem root");
    rest.unshift(basename(path));
    path = dirname(path);
  }
  return join(realpathSync.native(path), ...rest);
}

export function absolutePath(raw: string, cwd: string, read: boolean) {
  // Mirror Pi's built-in file tool path handling, including its screenshot fallbacks.
  let path = raw.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  if (process.platform === "win32") {
    path = path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/|$)/i, "$1:/");
  }
  if (path === "~" || path.startsWith("~/") || path.startsWith(`~${sep}`)) path = join(homedir(), path.slice(2));
  if (path.startsWith("file://")) path = fileURLToPath(path);
  path = resolve(cwd, path);
  if (read && !existsSync(path)) {
    const nfd = path.normalize("NFD");
    const variants = [path.replace(/ (AM|PM)\./gi, "\u202f$1."), nfd, path.replaceAll("'", "’"), nfd.replaceAll("'", "’")];
    return variants.find(existsSync) ?? path;
  }
  return path;
}

export function describePath(path: string, cwd: string) {
  const rel = relative(cwd, path) || ".";
  const outside = isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
  return { absolute: path.split(sep).join("/"), relative: rel.split(sep).join("/"), outside };
}
