import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/engine.js";
import { PathPolicy } from "../src/paths.js";
import { scan } from "../src/scan.js";
import { buildTools, FIND_BUDGET_MS } from "../src/tools.js";
import { picture } from "./helpers.js";

async function folderWithPictures(count: number) {
  const dir = mkdtempSync(path.join(tmpdir(), "mcp-find-"));
  await picture(path.join(dir, "seed.jpg"));
  const bytes = (await import("node:fs")).readFileSync(path.join(dir, "seed.jpg"));
  for (let i = 0; i < count; i += 1) {
    const sub = path.join(dir, `d${i % 5}`);
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, `p${i}.jpg`), bytes);
  }
  const { policy } = await PathPolicy.create([dir], dir);
  return { dir, policy };
}

/** A clock that moves by `step` ms every time it is read. */
function slowClock(step: number) {
  let t = 0;
  return () => (t += step);
}

describe("find_images has a time budget", () => {
  it("stops when the budget is used, says why, and keeps what it found", async () => {
    const { dir, policy } = await folderWithPictures(200);
    const full = await scan(policy, [dir], { recursive: true });
    expect(full.stoppedBecause).toBeNull();
    const partial = await scan(policy, [dir], { recursive: true, budgetMs: 100, now: slowClock(10) });
    expect(partial.stoppedBecause).toBe("time");
    expect(partial.truncated).toBe(true);
    expect(partial.candidates.length).toBeGreaterThan(0);
    expect(partial.candidates.length).toBeLessThan(full.candidates.length);
  });

  it("reports progress while it looks", async () => {
    const { dir, policy } = await folderWithPictures(1200);
    const calls: Array<[number, number]> = [];
    await scan(policy, [dir], { recursive: true, onProgress: (looked, found) => calls.push([looked, found]) });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[0]![0]).toBe(500);
  });

  it("the tool answer says it is partial and how to narrow it", async () => {
    const { dir, policy } = await folderWithPictures(200);
    const env = { policy, options: {}, session: { sent: 0 }, now: slowClock(FIND_BUDGET_MS / 10) } as unknown as Env;
    const tool = buildTools(env).find((t) => t.name === "find_images")!;
    const answer = await tool.handler({ paths: [dir] } as never, undefined);
    const out = answer.structuredContent as Record<string, unknown>;
    expect(out.partial).toBe(true);
    expect(out.stopped_because).toBe("time");
    expect(out.truncated).toBe(true);
    expect(String(out.message)).toMatch(/PARTIAL/);
    expect(String(out.message)).toMatch(/subfolder/);
    expect(String(out.message)).toMatch(/glob/);
    expect(answer.content[0]!.text).toMatch(/PARTIAL/);
  });

  it("a folder that is looked at completely is not partial", async () => {
    const { dir, policy } = await folderWithPictures(20);
    const env = { policy, options: {}, session: { sent: 0 } } as unknown as Env;
    const tool = buildTools(env).find((t) => t.name === "find_images")!;
    const out = (await tool.handler({ paths: [dir] } as never, undefined)).structuredContent as Record<string, unknown>;
    expect(out.partial).toBe(false);
    expect(out.stopped_because).toBeUndefined();
    expect(out.found).toBe(21);
  });
});
