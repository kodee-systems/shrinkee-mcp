import { open, opendir, lstat } from "node:fs/promises";
import path from "node:path";
import { isInside, PathPolicy } from "./paths.js";
import { sniffKind, type ImageKind } from "./sniff.js";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Entries looked at in one call. A folder with more is cut off and the answer says so. */
export const MAX_ENTRIES = 100_000;

const GLOB_CHARS = /[*?[\]{}]/;
const DEFAULT_OUTPUT = /^(.+)\.(?:min|resized)(?:\.[a-z]+)?\.(?:webp|avif|jpg|png|jxl)$/i;
const ORIGINAL_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "avif", "heic", "heif", "tif", "tiff", "gif", "jxl", "JPG", "JPEG", "PNG", "HEIC"];

/** A result of an earlier run: it has a default suffix and its original is beside it. */
export async function besideItsOriginal(file: string): Promise<boolean> {
  const match = path.basename(file).match(DEFAULT_OUTPUT);
  if (!match) return false;
  for (const extension of ORIGINAL_EXTENSIONS) {
    if (await lstat(path.join(path.dirname(file), `${match[1]}.${extension}`)).catch(() => null)) return true;
  }
  return false;
}

export type Candidate = { path: string; real: string; size: number; mtimeMs: number; kind: ImageKind; from: string };
export type Skipped = { path: string; reason: string };

export type ScanResult = {
  candidates: Candidate[];
  skipped: Skipped[];
  notFound: string[];
  entriesLooked: number;
  truncated: boolean;
  /** Why the walk stopped early: its time budget ended, or it looked at the most entries it takes in one call. */
  stoppedBecause: "time" | "entries" | null;
};

function isHiddenOrVendor(name: string): boolean {
  return name.startsWith(".") || name === "node_modules";
}

/** Turns `**`, `*`, `?` and `{a,b}` into a pattern. Works on paths with '/' as the separator. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i += 1;
        if (glob[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else out += ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) out += "\\{";
      else {
        out += `(?:${glob.slice(i + 1, end).split(",").map((part) => part.replace(/[.+^$()|\\[\]*?]/g, "\\$&")).join("|")})`;
        i = end;
      }
    } else out += c.replace(/[.+^$()|\\[\]]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, process.platform === "win32" || process.platform === "darwin" ? "i" : "");
}

/** The part of a glob before the first segment that has a wildcard: where the walk starts. */
export function globBase(glob: string): { base: string; pattern: string } {
  const normalized = glob.replace(/\\/g, "/");
  const segments = normalized.split("/");
  const fixed: string[] = [];
  let i = 0;
  for (; i < segments.length - 1 && !GLOB_CHARS.test(segments[i]!); i += 1) fixed.push(segments[i]!);
  const base = fixed.length === 0 ? "." : fixed.join("/") || "/";
  // "C:" alone means the current folder of that drive, not its root.
  return { base: /^[A-Za-z]:$/.test(base) ? `${base}/` : base, pattern: segments.slice(i).join("/") };
}

async function sniffFile(file: string): Promise<ImageKind | null> {
  const handle = await open(file, "r");
  try {
    const head = new Uint8Array(64);
    const { bytesRead } = await handle.read(head, 0, 64, 0);
    return sniffKind(head.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

type Options = {
  recursive: boolean;
  outputSuffix?: string;
  /** Leave out, in folders and globs, the .min and .resized results that sit next to their original. */
  skipOutputs?: boolean;
  limit?: number;
  maxEntries?: number;
  /** Stop looking after this many milliseconds and say so. Without it the walk goes on until it is done. */
  budgetMs?: number;
  /** Called every few hundred entries with the number looked at and the pictures found so far. */
  onProgress?: (entriesLooked: number, found: number) => void;
  /** The clock; tests move it. */
  now?: () => number;
};

/**
 * Collects the pictures named by `inputs`: files, folders and globs. Every path is resolved first (links and
 * junctions included) and must be inside an allowed folder; hidden folders and node_modules are only
 * entered when the person named them. A file counts only when its first bytes say it is a picture.
 */
export async function scan(policy: PathPolicy, inputs: string[], options: Options): Promise<ScanResult> {
  const result: ScanResult = { candidates: [], skipped: [], notFound: [], entriesLooked: 0, truncated: false, stoppedBecause: null };
  const seen = new Set<string>();
  const now = options.now ?? Date.now;
  const deadline = options.budgetMs === undefined ? Infinity : now() + options.budgetMs;

  const consider = async (display: string, real: string, info: { size: number; mtimeMs: number }, from: string, walked = false): Promise<"not-a-picture" | undefined> => {
    const { size, mtimeMs } = info;
    const key = process.platform === "win32" || process.platform === "darwin" ? real.toLowerCase() : real;
    if (seen.has(key)) return;
    seen.add(key);
    if (size === 0) return void result.skipped.push({ path: display, reason: "the file is empty" });
    if (size > MAX_FILE_BYTES) return void result.skipped.push({ path: display, reason: "the file is larger than 50 MiB" });
    if ((options.outputSuffix && path.basename(real).includes(`${options.outputSuffix}.`)) || (walked && options.skipOutputs && (await besideItsOriginal(real)))) {
      return void result.skipped.push({ path: display, reason: "looks like an output of an earlier run" });
    }
    let kind: ImageKind | null;
    try {
      kind = await sniffFile(real);
    } catch {
      return void result.skipped.push({ path: display, reason: "the file cannot be read" });
    }
    if (!kind) return "not-a-picture"; // in a folder that is not worth a line; a named file gets one
    result.candidates.push({ path: display, real, size, mtimeMs, kind, from });
  };

  const walk = async (dir: string, matches: ((relative: string) => boolean) | null, from: string, recursive: boolean) => {
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      result.skipped.push({ path: dir, reason: "the folder cannot be read" });
      return;
    }
    for await (const entry of handle) {
      if (now() >= deadline) {
        result.truncated = true;
        result.stoppedBecause = "time";
        return;
      }
      if (result.entriesLooked >= (options.maxEntries ?? MAX_ENTRIES) || (options.limit !== undefined && result.candidates.length >= options.limit)) {
        result.truncated = true;
        result.stoppedBecause ??= "entries";
        return;
      }
      result.entriesLooked += 1;
      if (options.onProgress && result.entriesLooked % 500 === 0) options.onProgress(result.entriesLooked, result.candidates.length);
      const full = path.join(dir, entry.name);
      const relative = path.relative(from, full).split(path.sep).join("/");
      const info = await lstat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        if (isHiddenOrVendor(entry.name)) continue;
        if (recursive) await walk(full, matches, from, recursive);
        continue;
      }
      if (matches && !matches(relative)) continue;
      if (info.isSymbolicLink()) {
        // A link inside an allowed folder may point outside it: it is followed only where it ends inside.
        const checked = await policy.check(full);
        if (!checked.ok) {
          result.skipped.push({ path: full, reason: `a link that leaves the allowed folders` });
          continue;
        }
        const target = await lstat(checked.real).catch(() => null);
        if (target?.isFile()) await consider(full, checked.real, target, isInside(from, checked.real) ? from : path.dirname(checked.real), true);
        continue;
      }
      if (info.isFile()) {
        const checked = await policy.check(full);
        if (checked.ok) await consider(full, checked.real, info, from, true);
      }
    }
  };

  for (const input of inputs) {
    // A name such as "photo {1}.jpg" is a file when it exists, and a pattern only when it does not.
    const literal = GLOB_CHARS.test(input) ? await policy.check(input) : null;
    const isGlob = literal !== null && !(literal.ok && (await lstat(literal.real).catch(() => null)));
    const { base, pattern } = isGlob ? globBase(input) : { base: input, pattern: "" };
    const checkedBase = await policy.check(base);
    if (!checkedBase.ok) {
      result.skipped.push({ path: input, reason: checkedBase.reason });
      continue;
    }
    const info = await lstat(checkedBase.real).catch(() => null);
    if (!info) {
      result.notFound.push(input);
      continue;
    }
    if (isGlob) {
      if (!info.isDirectory()) {
        result.notFound.push(input);
        continue;
      }
      const matcher = globToRegExp(pattern);
      const deep = pattern.includes("/") || pattern.includes("**");
      await walk(checkedBase.real, (relative) => matcher.test(relative), checkedBase.real, deep);
    } else if (info.isDirectory()) {
      await walk(checkedBase.real, null, checkedBase.real, options.recursive);
    } else if (info.isFile()) {
      if ((await consider(input, checkedBase.real, info, path.dirname(checkedBase.real))) === "not-a-picture") {
        result.skipped.push({ path: input, reason: "not a picture the API takes (it is judged by the content, not the extension)" });
      }
    }
  }
  result.candidates.sort((a, b) => a.real.localeCompare(b.real));
  return result;
}
