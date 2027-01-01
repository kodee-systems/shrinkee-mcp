import { realpath, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isUnreplaced } from "./clients.js";

const WINDOWS = process.platform === "win32";
const FOLD_CASE = WINDOWS || process.platform === "darwin";

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;

/** Folders that are never allowed, whatever the options say: they hold the system or everything of the user. */
const SYSTEM_FOLDERS_POSIX = ["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/proc", "/root", "/run", "/sbin", "/sys", "/usr", "/System", "/Library"];
const SYSTEM_FOLDERS_WINDOWS = ["windows", "program files", "program files (x86)", "programdata", "users", "$recycle.bin", "system volume information"];

export type PathCheck = { ok: true; real: string } | { ok: false; reason: string };

function fold(value: string): string {
  return FOLD_CASE ? value.toLowerCase() : value;
}

/** True when `child` is `root` or lies under it. Both are absolute, resolved paths. */
export function isInside(root: string, child: string): boolean {
  const relative = path.relative(fold(root), fold(child));
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Rules that need no file system: shapes of a path that are never a plain file name on a plain folder. */
export function lexicalProblem(input: string): string | null {
  if (input.length === 0) return "the path is empty";
  if (input.includes("\0")) return "the path has a NUL character";
  if (WINDOWS) {
    if (input.startsWith("\\\\") || input.startsWith("//")) return "network (UNC) and device paths (\\\\?\\, \\\\.\\) are not allowed";
    const afterDrive = /^[a-zA-Z]:/.test(input) ? input.slice(2) : input;
    if (afterDrive.includes(":")) return "a ':' in a name (an alternate data stream) is not allowed";
    for (const segment of input.split(/[\\/]+/)) {
      if (segment === "" || /^[a-zA-Z]:$/.test(segment)) continue;
      const bare = segment.split(".")[0] ?? segment;
      if (RESERVED_WINDOWS_NAMES.test(bare.trimEnd())) return `'${segment}' is a reserved Windows device name`;
      if (segment !== "." && segment !== ".." && /[. ]$/.test(segment)) return `'${segment}' ends with a dot or a space`;
    }
  }
  return null;
}

async function realpathOfDeepestExisting(target: string): Promise<{ real: string; missing: string[] }> {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      const real = await realpath(current);
      return { real: path.join(real, ...missing.reverse()), missing };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** The folders a tool may read from and write to. */
export class PathPolicy {
  private constructor(
    readonly roots: string[],
    readonly base: string,
  ) {}

  /** Resolves every folder (links and junctions followed) and refuses the ones that are never allowed. */
  static async create(folders: string[], base = process.cwd()): Promise<{ policy: PathPolicy; refused: Array<{ folder: string; reason: string }> }> {
    const roots: string[] = [];
    const refused: Array<{ folder: string; reason: string }> = [];
    for (const folder of folders) {
      const problem = isUnreplaced(folder) ? "the client did not replace this variable with a folder" : lexicalProblem(folder);
      if (problem) {
        refused.push({ folder, reason: problem });
        continue;
      }
      let real: string;
      try {
        real = await realpath(path.resolve(base, folder));
        if (!(await lstat(real)).isDirectory()) throw new Error("not a folder");
      } catch {
        refused.push({ folder, reason: "the folder does not exist" });
        continue;
      }
      const danger = dangerousFolder(real);
      if (danger) {
        refused.push({ folder, reason: danger });
        continue;
      }
      if (!roots.some((r) => fold(r) === fold(real))) roots.push(real);
    }
    // The base is resolved too, so relative names in answers match the resolved paths (short names, links).
    let realBase = await realpath(base).catch(() => path.resolve(base));
    // A client may start the server in a folder that is never allowed (a plugin in the home folder). Relative
    // paths of a call then start at the first folder that was named, which is the project.
    if (roots.length > 0 && dangerousFolder(realBase)) realBase = roots[0]!;
    return { policy: new PathPolicy(roots, realBase), refused };
  }

  /** Resolves a path, also one that does not exist yet, and says whether it is inside an allowed folder. */
  async check(input: string): Promise<PathCheck> {
    const problem = lexicalProblem(input);
    if (problem) return { ok: false, reason: problem };
    const absolute = path.resolve(this.base, input);
    let real: string;
    try {
      real = (await realpathOfDeepestExisting(absolute)).real;
    } catch {
      return { ok: false, reason: "the path cannot be resolved" };
    }
    if (!this.roots.some((root) => isInside(root, real))) {
      return { ok: false, reason: "the path is outside the allowed folders" };
    }
    return { ok: true, real };
  }

  describe(): string[] {
    return [...this.roots];
  }
}

/** A folder that must never be allowed by accident: a drive root, the home folder or a parent of it, a system folder. */
export function dangerousFolder(real: string): string | null {
  const resolved = path.resolve(real);
  if (path.parse(resolved).root === resolved) return "a drive or file system root is never allowed";
  const home = path.resolve(homedir());
  if (fold(resolved) === fold(home)) return "the home folder is never allowed (name a folder inside it)";
  if (isInside(resolved, home)) return "a folder that contains the home folder is never allowed";
  if (WINDOWS) {
    const top = path.relative(path.parse(resolved).root, resolved).split(path.sep)[0]?.toLowerCase() ?? "";
    if (SYSTEM_FOLDERS_WINDOWS.includes(top) && !isInside(home, resolved)) return "a system folder is never allowed";
  } else {
    for (const system of SYSTEM_FOLDERS_POSIX) {
      if (isInside(system, resolved) && !isInside(home, resolved)) return "a system folder is never allowed";
    }
  }
  return null;
}
