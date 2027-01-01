import { homedir } from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { isUnreplaced } from "./clients.js";

export type Options = {
  allowDirs: string[];
  allowOverwrite: boolean;
  maxImagesPerSession: number;
  baseUrl?: string;
  concurrency: number;
  callBudgetSeconds: number;
  /** Test hook: entries looked at in one scan. */
  maxEntries?: number;
  help: boolean;
  version: boolean;
};

export class OptionError extends Error {}

export const HELP = `shrinkee-mcp: Shrinkee for AI assistants (MCP, stdio)

The API key comes from SHRINKEE_API_KEY, or from the login of the Shrinkee CLI (shrinkee login).

Options:
  --allow-dir <folder>            A folder the tools may read and write besides the one the client started
                                  the server in. Repeat it for more. A home folder, a drive root and system
                                  folders are refused.
  --allow-overwrite               Let a call with overwrite: true replace a file (the default never does).
  --max-images-per-session <n>    Hard limit of images sent to the API in this run (default 500).
  --concurrency <1-16>            Images in flight (default 4).
  --call-budget-seconds <n>       A call stops starting new images after this long and says how to go on (default 45).
  --base-url <url>                Another API address (testing). Only here, never in a tool call.
  --version, --help
`;

function takeValue(args: string[], index: number, name: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new OptionError(`${name} needs a value`);
  return value;
}

function integer(value: string, name: string, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new OptionError(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

export function parseArgs(args: string[], env: NodeJS.ProcessEnv = process.env): Options {
  const options: Options = {
    allowDirs: [],
    allowOverwrite: false,
    maxImagesPerSession: 500,
    concurrency: 4,
    callBudgetSeconds: 45,
    help: false,
    version: false,
  };
  if (env.SHRINKEE_BASE_URL?.trim()) options.baseUrl = env.SHRINKEE_BASE_URL.trim();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const value = () => {
      if (inline !== undefined) return inline;
      const v = takeValue(args, i, name);
      i += 1;
      return v;
    };
    switch (name) {
      case "--allow-dir":
        options.allowDirs.push(value());
        break;
      case "--allow-overwrite":
        options.allowOverwrite = true;
        break;
      case "--max-images-per-session":
        options.maxImagesPerSession = integer(value(), name, 1, 1_000_000);
        break;
      case "--concurrency":
        options.concurrency = integer(value(), name, 1, 16);
        break;
      case "--call-budget-seconds":
        options.callBudgetSeconds = integer(value(), name, 5, 3600);
        break;
      case "--base-url":
        options.baseUrl = value();
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--version":
      case "-v":
        options.version = true;
        break;
      default:
        throw new OptionError(`unknown option ${arg}`);
    }
  }
  if (options.baseUrl) {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      throw new OptionError("--base-url is not a valid address");
    }
    const local = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
      throw new OptionError("--base-url must be https (http only for localhost)");
    }
  }
  return options;
}

export type KeySource = "environment" | "shrinkee login" | "none";

function configPath(env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return path.join(xdg, "shrinkee", "config.json");
  if (process.platform === "win32") return path.join(env.APPDATA?.trim() || path.join(homedir(), "AppData", "Roaming"), "shrinkee", "config.json");
  return path.join(homedir(), ".config", "shrinkee", "config.json");
}

/** Why there is no key, when the client passed the name of the variable instead of its value. */
export function keyProblem(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.SHRINKEE_API_KEY?.trim() ?? "";
  return isUnreplaced(value) ? ` SHRINKEE_API_KEY holds the text ${value}: the client did not replace it. Set the variable, then restart the client.` : "";
}

/** The key: the environment first, then the login of the Shrinkee CLI. Never logged, never returned to a tool. */
export async function resolveApiKey(env: NodeJS.ProcessEnv = process.env): Promise<{ key: string; source: KeySource } | { key: null; source: "none" }> {
  const fromEnv = env.SHRINKEE_API_KEY?.trim();
  if (fromEnv && !isUnreplaced(fromEnv)) return { key: fromEnv, source: "environment" };
  try {
    const parsed = JSON.parse(await readFile(configPath(env), "utf8")) as { token?: unknown };
    if (typeof parsed.token === "string" && parsed.token.length > 0) return { key: parsed.token, source: "shrinkee login" };
  } catch {
    /* no login */
  }
  return { key: null, source: "none" };
}
