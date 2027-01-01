import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { isInside } from "../src/paths.js";
import { globBase } from "../src/scan.js";
import { connect, picture, project } from "./helpers.js";
import { startStub, type Stub } from "./stub.js";

let stub: Stub;
beforeAll(async () => {
  stub = await startStub();
});
afterAll(async () => {
  await stub.close();
});
afterEach(() => {
  stub.delayMs = 0;
  stub.onImage = undefined;
});

type Client = Awaited<ReturnType<typeof connect>>["client"];
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");
  return { s: (result.structuredContent ?? {}) as Record<string, any>, text, isError: result.isError === true };
}

async function session(files: string[], options: { key?: string; args?: string[] } = {}) {
  const cwd = project();
  for (const f of files) await picture(path.join(cwd, f), 48, 32);
  const before = stub.requests.length;
  const billed = stub.billed;
  const { client } = await connect({ cwd, env: { SHRINKEE_API_KEY: options.key ?? "key-ok", SHRINKEE_BASE_URL: stub.url }, args: options.args });
  return { cwd, client, sent: () => stub.requests.length - before, billed: () => stub.billed - billed };
}
const outputs = (folder: string) => readdirSync(folder).filter((f) => /\.(min|resized)\./.test(f)).sort();

describe("two pictures with one output", () => {
  it("sends only the first and names the other file", async () => {
    const { cwd, client, sent } = await session(["a.jpg", "a.png"]);
    const plan = await call(client, "optimize_images", { paths: ["."], format: "webp", dry_run: true });
    expect(plan.s.failures).toEqual([expect.objectContaining({ input: "a.png", code: "OUTPUT_NAME_CONFLICT" })]);
    expect(plan.s.failures[0].message).toContain("a.jpg");
    expect(plan.text).toContain("OUTPUT_NAME_CONFLICT");
    expect(sent()).toBe(0);

    const run = await call(client, "optimize_images", { paths: ["."], format: "webp" });
    expect(sent()).toBe(1);
    expect(run.s.status).toBe("partial");
    expect(run.s.summary).toMatchObject({ processed: 1, images_charged: 1, failed: 1 });
    expect(run.s.failures[0]).toMatchObject({ input: "a.png", code: "OUTPUT_NAME_CONFLICT" });
    expect(outputs(cwd)).toEqual(["a.min.webp"]);
    await client.close();
  });

  it("does not replace the first result with overwrite", async () => {
    const { client, sent } = await session(["a.jpg", "a.png"], { args: ["--allow-overwrite"] });
    const run = await call(client, "optimize_images", { paths: ["."], format: "webp", overwrite: true });
    expect(sent()).toBe(1);
    expect(run.s.failures[0].code).toBe("OUTPUT_NAME_CONFLICT");
    await client.close();
  });

  it("also when two allowed folders are written into one output folder", async () => {
    const other = project();
    await picture(path.join(other, "a.jpg"), 48, 32);
    const { cwd, client, sent } = await session(["a.jpg"], { args: ["--allow-dir", other] });
    const run = await call(client, "optimize_images", { paths: ["a.jpg", path.join(other, "a.jpg")], output_dir: "out", format: "webp" });
    expect(sent()).toBe(1);
    expect(run.s.failures[0].code).toBe("OUTPUT_NAME_CONFLICT");
    expect(outputs(path.join(cwd, "out"))).toEqual(["a.min.webp"]);
    await client.close();
  });

  it.runIf(process.platform === "win32" || process.platform === "darwin")("names that differ only in case are one name", async () => {
    const { client, sent } = await session(["Photo.jpg", "photo.png"]);
    const run = await call(client, "optimize_images", { paths: ["."], format: "webp" });
    expect(sent()).toBe(1);
    expect(run.s.failures[0].code).toBe("OUTPUT_NAME_CONFLICT");
    await client.close();
  });
});

describe("only the output of this call counts as done", () => {
  it("another format of an earlier run does not", async () => {
    const { cwd, client, sent } = await session(["a.jpg"]);
    await call(client, "optimize_images", { paths: ["a.jpg"], format: "webp" });
    const avif = await call(client, "optimize_images", { paths: ["a.jpg"], format: "avif" });
    expect(avif.s.summary).toMatchObject({ processed: 1, images_charged: 1, skipped_existing: 0 });
    expect(outputs(cwd)).toEqual(["a.min.avif", "a.min.webp"]);
    const again = await call(client, "optimize_images", { paths: ["a.jpg"], format: "avif" });
    expect(again.s.status).toBe("nothing_to_do");
    expect(sent()).toBe(2);
    await client.close();
  });

  it("without a format, the output of another picture does not", async () => {
    const { cwd, client, sent } = await session(["a.jpg", "a.png"]);
    await call(client, "optimize_images", { paths: ["a.jpg"] });
    const all = await call(client, "optimize_images", { paths: ["."] });
    expect(all.s.summary).toMatchObject({ processed: 1, skipped_existing: 1, failed: 0 });
    expect(outputs(cwd)).toEqual(["a.min.jpg", "a.min.png"]);
    await call(client, "optimize_images", { paths: ["."] });
    expect(sent()).toBe(2);
    await client.close();
  });

  it("a result in another format than asked is never paid twice", async () => {
    const { cwd, client, sent } = await session(["a.jpg"], { key: "key-fallback" });
    const first = await call(client, "optimize_images", { paths: ["a.jpg"], format: "avif" });
    expect(first.s.files[0].output).toBe("a.min.avif.png");
    const again = await call(client, "optimize_images", { paths: ["."], format: "avif" });
    expect(again.s.status).toBe("nothing_to_do");
    expect(sent()).toBe(1);
    expect(outputs(cwd)).toEqual(["a.min.avif.png"]);
    await client.close();
  });
});

describe("images_charged is what the user pays", () => {
  it("counts a result that could not be written, and says so", async () => {
    const { cwd, client, billed } = await session(["a.jpg"]);
    stub.onImage = () => mkdirSync(path.join(cwd, "a.min.webp"));
    const run = await call(client, "optimize_images", { paths: ["a.jpg"], format: "webp" });
    expect(billed()).toBe(1);
    expect(run.s.summary).toMatchObject({ images_charged: 1, processed: 0, failed: 1, bytes_before: 0 });
    expect(run.s.failures[0].message).toContain("charged");
    expect(run.s.failures[0].message).toContain("not saved");
    expect(run.text).toContain("1 charged");
    expect(run.isError).toBe(true);
    await client.close();
  });

  it("also when the folder now leads elsewhere", async () => {
    const { cwd, client } = await session(["in/a.jpg"]);
    const outside = project();
    stub.onImage = () => {
      rmSync(path.join(cwd, "out"), { recursive: true });
      symlinkSync(outside, path.join(cwd, "out"), process.platform === "win32" ? "junction" : "dir");
    };
    const run = await call(client, "optimize_images", { paths: ["in"], output_dir: "out/x", format: "webp" });
    expect(run.s.failures[0].code).toBe("OUTPUT_NOT_ALLOWED");
    expect(run.s.failures[0].message).toContain("charged");
    expect(run.s.summary.images_charged).toBe(1);
    expect(readdirSync(outside)).toEqual([]);
    await client.close();
  });
});

describe("nothing is sent that cannot be saved", () => {
  it("an output folder that is a file", async () => {
    const { cwd, client, sent } = await session(["a.jpg"]);
    writeFileSync(path.join(cwd, "thumbs"), "a file, not a folder");
    const run = await call(client, "optimize_images", { paths: ["a.jpg"], output_dir: "thumbs" });
    expect(run.isError).toBe(true);
    expect(sent()).toBe(0);
    await client.close();
  });

  it("an original is never the target, also with an empty suffix", async () => {
    const { cwd, client, sent } = await session(["a.jpg", "a.png"], { args: ["--allow-overwrite"] });
    const png = readFileSync(path.join(cwd, "a.png"));
    const overwrite = await call(client, "optimize_images", { paths: ["."], format: "png", suffix: "", overwrite: true });
    expect(overwrite.isError).toBe(true);
    expect(readFileSync(path.join(cwd, "a.png")).equals(png)).toBe(true);
    const plain = await call(client, "optimize_images", { paths: ["."], format: "png", suffix: "" });
    expect(plain.s.failures.map((f: any) => f.code)).toContain("OUTPUT_IS_AN_ORIGINAL");
    expect(sent()).toBe(0);
    await client.close();
  });

  it("a resize does not send the optimized copies that lie beside their originals", async () => {
    const { cwd, client, sent } = await session(["s/a.jpg", "s/b.jpg"]);
    await call(client, "optimize_images", { paths: ["s"], format: "webp" });
    await picture(path.join(cwd, "thumbs/c.resized.jpg"), 48, 32);
    const resize = await call(client, "resize_images", { paths: ["s"], width: 20 });
    expect(resize.s.summary.processed).toBe(2);
    const own = await call(client, "optimize_images", { paths: ["thumbs"] });
    expect(own.s.summary.processed).toBe(1);
    expect(sent()).toBe(5);
    await client.close();
  });
});

describe("cost limits", () => {
  it("the time budget of a call lets the pictures already sent finish", async () => {
    const files = Array.from({ length: 8 }, (_, i) => `s/${i}.jpg`);
    const { client, billed } = await session(files, { args: ["--concurrency", "4", "--call-budget-seconds", "5"] });
    stub.delayMs = 3200;
    const run = await call(client, "optimize_images", { paths: ["s"], format: "webp" });
    await new Promise((r) => setTimeout(r, 3500));
    expect(run.s.summary.images_charged).toBe(billed());
    expect(run.s.summary.processed).toBe(8);
    await client.close();
  });

  it("pictures that were never sent do not use up the session limit", async () => {
    const files = Array.from({ length: 10 }, (_, i) => `s/${i}.jpg`);
    const { client } = await session(files, { key: "key-402", args: ["--max-images-per-session", "10", "--concurrency", "1"] });
    await call(client, "optimize_images", { paths: ["s"] });
    const second = await call(client, "optimize_images", { paths: ["s"] });
    expect(second.s.message).toContain("Stopped");
    expect(second.s.message).not.toContain("limit");
    await client.close();
  });

  it("two calls at once stay under the session limit together", async () => {
    const { client, sent } = await session(["one/a.jpg", "one/b.jpg", "two/c.jpg", "two/d.jpg"], { args: ["--max-images-per-session", "2"] });
    stub.delayMs = 200;
    await Promise.all([call(client, "optimize_images", { paths: ["one"] }), call(client, "optimize_images", { paths: ["two"] })]);
    expect(sent()).toBe(2);
    await client.close();
  });

  it("a second call for the same pictures does not send them while the first still works", async () => {
    const { client, sent } = await session(["a.jpg", "b.jpg"]);
    stub.delayMs = 500;
    const [one, two] = await Promise.all([call(client, "optimize_images", { paths: ["."] }), call(client, "optimize_images", { paths: ["."] })]);
    expect(sent()).toBe(2);
    expect(`${one.text}\n${two.text}`).toContain("another call");
    await client.close();
  });

  it("pictures that could not be made smaller are not sent again", async () => {
    const { client, sent } = await session(["a.jpg", "b.jpg", "c.jpg"], { key: "key-kept" });
    await call(client, "optimize_images", { paths: ["."], max_images: 2 });
    const next = await call(client, "optimize_images", { paths: ["."], max_images: 2 });
    expect(sent()).toBe(3);
    expect(next.s.summary.kept_original).toBe(3);
    await client.close();
  });
});

describe("answers a model can act on", () => {
  it("the report file has every picture, not the first twenty", async () => {
    const files = Array.from({ length: 25 }, (_, i) => `s/${String(i).padStart(2, "0")}.jpg`);
    const { cwd, client } = await session(files);
    await call(client, "optimize_images", { paths: ["s"], format: "webp", report_file: "report.json" });
    const report = JSON.parse(readFileSync(path.join(cwd, "report.json"), "utf8"));
    expect(report.files).toHaveLength(25);
    await client.close();
  });

  it("says why a named path was left out", async () => {
    const { cwd, client } = await session(["a.jpg"]);
    writeFileSync(path.join(cwd, "notes.jpg"), "this is a text file, not a picture");
    const run = await call(client, "optimize_images", { paths: ["notes.jpg", "gone.jpg"] });
    expect(run.text).toContain("notes.jpg");
    expect(run.text).toContain("not a picture");
    expect(run.text).toContain("gone.jpg");
    await client.close();
  });

  it("says when a folder was not looked at completely", async () => {
    const { run, client } = await (async () => {
      const made = await session(["s/a.jpg", "s/b.jpg", "s/c.jpg"]);
      await made.client.close();
      const { createShrinkeeServer } = await import("../src/server.js");
      const { parseArgs } = await import("../src/options.js");
      const { run: engine } = await import("../src/engine.js");
      const { env } = await createShrinkeeServer({ ...parseArgs([], {}), maxEntries: 2 }, { cwd: made.cwd });
      return { client: made.client, run: await engine(env, { kind: "optimize", params: {} }, { paths: ["s"], dry_run: true }, () => undefined, undefined) };
    })();
    expect(run.message).toContain("PARTIAL");
    await client.close().catch(() => undefined);
  });

  it("a daily cap is not answered with 'wait 30 seconds'", async () => {
    const { client } = await session(["a.jpg"], { key: "key-daily" });
    const run = await call(client, "optimize_images", { paths: ["a.jpg"] });
    expect(run.s.next_step).toContain("tomorrow");
    await client.close();
  });

  it("the instructions and the README say what the product does", async () => {
    const { client } = await session([]);
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("One API for the images in your product.");
    expect(instructions).toContain("convert");
    expect(instructions).toContain("resize");
    const readme = readFileSync(path.join(import.meta.dirname, "../README.md"), "utf8");
    expect(readme).toContain("One API for the images in your product.");
    await client.close();
  });
});

describe("paths", () => {
  it("a file whose name looks like a glob is taken as that file", async () => {
    const { cwd, client, sent } = await session(["photo {1}.jpg"]);
    const run = await call(client, "optimize_images", { paths: ["photo {1}.jpg"], format: "webp" });
    expect(sent()).toBe(1);
    expect(existsSync(path.join(cwd, "photo {1}.min.webp"))).toBe(true);
    expect(run.s.status).toBe("done");
    await client.close();
  });

  it.runIf(process.platform === "win32")("a glob directly under a drive starts at the drive root", () => {
    expect(globBase("C:/*.png").base).toBe("C:/");
  });

  it("a folder whose name starts with two dots is inside its parent", () => {
    const root = path.resolve("proj");
    expect(isInside(root, path.join(root, "..old", "a.jpg"))).toBe(true);
    expect(isInside(root, path.resolve(root, ".."))).toBe(false);
  });

  it("a very long name can be saved", async () => {
    const stem = "n".repeat(process.platform === "win32" ? 100 : 236);
    const { cwd, client } = await session([`${stem}.jpg`]);
    const run = await call(client, "optimize_images", { paths: ["."], format: "webp" });
    expect(run.s.failures).toEqual([]);
    expect(existsSync(path.join(cwd, `${stem}.min.webp`))).toBe(true);
    await client.close();
  });
});

describe("output_dir", () => {
  it("holds the layout of the folder that was named, not of the whole project", async () => {
    const { cwd, client } = await session(["assets/a.jpg", "assets/sub/b.jpg", "one/c.jpg"]);
    await call(client, "resize_images", { paths: ["assets", "one/c.jpg"], width: 20, output_dir: "thumbs" });
    expect(existsSync(path.join(cwd, "thumbs", "a.resized.jpg"))).toBe(true);
    expect(existsSync(path.join(cwd, "thumbs", "sub", "b.resized.jpg"))).toBe(true);
    expect(existsSync(path.join(cwd, "thumbs", "c.resized.jpg"))).toBe(true);
    await client.close();
  });

  it("does not send two named files that would land on one name", async () => {
    const { client, sent } = await session(["one/a.jpg", "two/a.jpg"]);
    const run = await call(client, "optimize_images", { paths: ["one/a.jpg", "two/a.jpg"], output_dir: "out" });
    expect(sent()).toBe(1);
    expect(run.s.failures[0].code).toBe("OUTPUT_NAME_CONFLICT");
    await client.close();
  });
});

describe("estimates and sizes", () => {
  it("find_images does not count results of earlier runs as pictures to pay for", async () => {
    const { client } = await session(["a.jpg", "b.jpg"]);
    await call(client, "optimize_images", { paths: ["."], format: "webp" });
    const found = await call(client, "find_images", { paths: ["."] });
    expect(found.s.found).toBe(4);
    expect(found.s.max_images_charged_if_optimized).toBe(2);
    expect(found.s.message).toContain("at most 2");
    await client.close();
  });

  it("calls a bigger result larger, not negative savings", async () => {
    const { textOf } = await import("../src/tools.js");
    const text = textOf({ status: "done", message: "m", files: [{ input: "a.png", output: "a.min.avif", bytes_before: 100, bytes_after: 250, saved_percent: -150 }], files_omitted: 0, failures: [], skipped: [], not_found: [], summary: { found: 1, processed: 1, kept_original: 0, skipped_existing: 0, failed: 0, images_charged: 1, bytes_before: 100, bytes_after: 250, saved_percent: -150 }, is_error: false });
    expect(text).toContain("150% larger");
  });
});
