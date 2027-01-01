import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PathPolicy } from "../src/paths.js";
import { scan } from "../src/scan.js";
import { picture } from "./helpers.js";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    opendir: (dir: string) => (dir.endsWith("locked") ? Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" })) : real.opendir(dir)),
  };
});

describe("a folder that cannot be read", () => {
  it("is named and the rest is still done", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mcp-unit-"));
    mkdirSync(path.join(dir, "locked"));
    await picture(path.join(dir, "a.jpg"), 40, 30);
    const { policy } = await PathPolicy.create([dir], dir);
    const result = await scan(policy, ["."], { recursive: true });
    expect(result.candidates).toHaveLength(1);
    expect(result.skipped).toEqual([expect.objectContaining({ reason: "the folder cannot be read" })]);
  });
});
