import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, picture, project } from "./helpers.js";
import { startStub, type Stub } from "./stub.js";

let stub: Stub;
beforeAll(async () => {
  stub = await startStub();
});
afterAll(async () => {
  await stub.close();
});

async function pictures(cwd: string, count: number, folder = "set") {
  for (let i = 0; i < count; i += 1) await picture(path.join(cwd, folder, `${String(i).padStart(3, "0")}.jpg`), 24, 24);
}

describe.each(["legacy", "modern"] as const)("a long job with a %s client", (era) => {
  it("300 pictures finish with progress and no timeout trouble", async () => {
    const cwd = project();
    await pictures(cwd, 300);
    const { client } = await connect({ cwd, era, env: { SHRINKEE_API_KEY: "key-ok", SHRINKEE_BASE_URL: stub.url }, args: ["--max-images-per-session", "1000"] });
    const progress: number[] = [];
    const before = stub.requests.length;
    const started = Date.now();
    const result = await client.callTool({ name: "optimize_images", arguments: { paths: ["set"], max_images: 300, format: "webp" } }, { onprogress: (p: { progress: number }) => void progress.push(p.progress), timeout: 120_000 } as never);
    const structured = result.structuredContent as { status: string; summary: { processed: number; images_charged: number }; files: unknown[]; files_omitted: number };
    expect(structured.status).toBe("done");
    expect(structured.summary).toMatchObject({ processed: 300, images_charged: 300 });
    expect(structured.files.length).toBe(20);
    expect(structured.files_omitted).toBe(280);
    expect(JSON.stringify(result.content).length).toBeLessThan(6000);
    expect(stub.requests.length - before).toBe(300);
    expect(progress.length).toBeGreaterThan(10);
    expect(progress[progress.length - 1]).toBe(300);
    expect(Date.now() - started).toBeLessThan(100_000);
    await client.close();
  });
});

describe("cancelling and budgets", () => {
  it("a cancelled call stops sending, leaves no partial files, and a second call finishes without charging twice", async () => {
    const cwd = project();
    await pictures(cwd, 40);
    stub.delayMs = 150;
    const { client } = await connect({ cwd, env: { SHRINKEE_API_KEY: "key-ok", SHRINKEE_BASE_URL: stub.url }, args: ["--concurrency", "2"] });
    const before = stub.requests.length;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1200);
    await client.callTool({ name: "optimize_images", arguments: { paths: ["set"] } }, { signal: controller.signal } as never).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1500));
    const sentAfterCancel = stub.requests.length - before;
    expect(sentAfterCancel).toBeLessThan(40);
    expect(readdirSync(path.join(cwd, "set")).filter((f) => f.endsWith(".shrinkee-part"))).toEqual([]);
    stub.delayMs = 0;
    const done = await client.callTool({ name: "optimize_images", arguments: { paths: ["set"], format: "webp" } });
    const s = done.structuredContent as { summary: { images_charged: number; skipped_existing: number } };
    expect(s.summary.images_charged + s.summary.skipped_existing).toBe(40);
    expect(stub.requests.length - before - sentAfterCancel).toBeLessThanOrEqual(40 - (40 - s.summary.images_charged) + 2);
    await client.close();
  });

  it("the time budget of one call ends the call early and says how to go on", async () => {
    const cwd = project();
    await pictures(cwd, 20);
    stub.delayMs = 300;
    const { client } = await connect({ cwd, env: { SHRINKEE_API_KEY: "key-ok", SHRINKEE_BASE_URL: stub.url }, args: ["--concurrency", "1", "--call-budget-seconds", "5"] });
    const result = await client.callTool({ name: "optimize_images", arguments: { paths: ["set"], format: "webp" } });
    stub.delayMs = 0;
    const s = result.structuredContent as { status: string; next_step?: string; summary: { processed: number } };
    expect(s.status).toBe("partial");
    expect(s.summary.processed).toBeGreaterThan(5);
    expect(s.summary.processed).toBeLessThan(20);
    expect(s.next_step).toContain("Call again with the same arguments");
    const rest = await client.callTool({ name: "optimize_images", arguments: { paths: ["set"], format: "webp" } });
    expect((rest.structuredContent as { status: string }).status).toBe("done");
    expect(readdirSync(path.join(cwd, "set")).filter((f) => f.endsWith(".webp")).length).toBe(20);
    await client.close();
  });
});

describe("several calls at the same time", () => {
  it("two calls on different folders both finish and write their own results", async () => {
    const cwd = project();
    await pictures(cwd, 8, "one");
    await pictures(cwd, 8, "two");
    const { client } = await connect({ cwd, env: { SHRINKEE_API_KEY: "key-ok", SHRINKEE_BASE_URL: stub.url } });
    const [a, b] = await Promise.all([
      client.callTool({ name: "optimize_images", arguments: { paths: ["one"], format: "webp" } }),
      client.callTool({ name: "resize_images", arguments: { paths: ["two"], width: 100, format: "webp" } }),
    ]);
    expect((a.structuredContent as { summary: { processed: number } }).summary.processed).toBe(8);
    expect((b.structuredContent as { summary: { processed: number } }).summary.processed).toBe(8);
    expect(existsSync(path.join(cwd, "one", "000.min.webp"))).toBe(true);
    expect(existsSync(path.join(cwd, "two", "000.resized.webp"))).toBe(true);
    await client.close();
  });
});
