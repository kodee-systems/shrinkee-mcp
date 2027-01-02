import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import sharp from "sharp";

export const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/index.js");

export type Era = "legacy" | "modern";

export async function connect(options: { cwd: string; env?: Record<string, string>; args?: string[]; era?: Era }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [dist, ...(options.args ?? [])],
    cwd: options.cwd,
    env: { ...(process.env as Record<string, string>), SHRINKEE_API_KEY: "", CLAUDE_PROJECT_DIR: "", XDG_CONFIG_HOME: path.join(options.cwd, ".no-config"), ...options.env },
    stderr: "pipe",
  });
  const client = new Client({ name: "shrinkee-mcp-test", version: "1.0.0" }, options.era === "modern" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : undefined);
  await client.connect(transport);
  return { client, transport };
}

export function project(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "shrinkee-mcp-"));
  return dir;
}

export async function picture(file: string, width = 320, height = 240, given?: "jpeg" | "png" | "webp"): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true });
  const ext = path.extname(file).toLowerCase();
  const format = given ?? (ext === ".png" ? "png" : ext === ".webp" ? "webp" : "jpeg");
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 7;
  for (let i = 0; i < pixels.length; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    pixels[i] = ((i % 251) + ((seed >> 16) % 23)) & 255;
  }
  const image = sharp(pixels, { raw: { width, height, channels: 3 } });
  writeFileSync(file, await (format === "jpeg" ? image.jpeg({ quality: 95 }) : format === "png" ? image.png() : image.webp({ quality: 95 })).toBuffer());
}
