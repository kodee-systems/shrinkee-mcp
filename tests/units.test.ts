import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clean } from "../src/engine.js";
import { FileProblem, readPicture } from "../src/files.js";
import { dangerousFolder, isInside, lexicalProblem, PathPolicy } from "../src/paths.js";
import { globBase, globToRegExp, scan } from "../src/scan.js";
import { sniffImage } from "../src/sniff.js";
import { picture } from "./helpers.js";

const temp = () => mkdtempSync(path.join(tmpdir(), "mcp-unit-"));

describe("paths", () => {
  it("lexical rules", () => {
    expect(lexicalProblem("")).toBeTruthy();
    expect(lexicalProblem("a\0b.jpg")).toBeTruthy();
    expect(lexicalProblem("photos/a.jpg")).toBeNull();
  });

  it.runIf(process.platform === "win32")("Windows shapes: UNC, device paths, alternate streams, reserved names, trailing dots", () => {
    for (const bad of ["\\\\server\\share\\a.jpg", "\\\\?\\E:\\a.jpg", "\\\\.\\PhysicalDrive0", "//server/share/a.jpg", "a.jpg:secret", "D:\\x\\a.jpg:stream", "CON", "photos\\nul.jpg", "COM1.txt", "LPT9", "name.", "dir \\a.jpg"]) {
      expect(lexicalProblem(bad), bad).toBeTruthy();
    }
    expect(lexicalProblem("D:\\me\\photos\\a.jpg")).toBeNull();
  });

  it("isInside never says yes to a sibling with the same prefix", () => {
    const root = path.resolve("/tmp/proj");
    expect(isInside(root, path.resolve("/tmp/proj/a/b.jpg"))).toBe(true);
    expect(isInside(root, path.resolve("/tmp/proj-evil/a.jpg"))).toBe(false);
    expect(isInside(root, path.resolve("/tmp/proj/../x"))).toBe(false);
  });

  it.runIf(process.platform === "win32")("letter case does not change the answer on Windows", async () => {
    const dir = temp();
    const { policy } = await PathPolicy.create([dir], dir);
    expect((await policy.check(path.join(dir.toUpperCase(), "a.jpg"))).ok).toBe(true);
  });

  it("home, drive roots and system folders are never allowed", () => {
    expect(dangerousFolder(homedir())).toBeTruthy();
    expect(dangerousFolder(path.parse(process.cwd()).root)).toBeTruthy();
    expect(dangerousFolder(path.dirname(homedir()))).toBeTruthy();
    expect(dangerousFolder(process.platform === "win32" ? `${process.env.SystemRoot ?? "D:\\Windows"}\\System32` : "/etc")).toBeTruthy();
    expect(dangerousFolder(path.join(homedir(), "projects", "site"))).toBeNull();
  });

  it("a link out of an allowed folder is resolved before it is judged", async () => {
    const dir = temp();
    const outside = temp();
    mkdirSync(path.join(dir, "inner"));
    try {
      symlinkSync(outside, path.join(dir, "inner", "out"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return;
    }
    const { policy } = await PathPolicy.create([dir], dir);
    expect((await policy.check(path.join(dir, "inner", "out", "a.jpg"))).ok).toBe(false);
    expect((await policy.check(path.join(dir, "inner", "new-file.jpg"))).ok).toBe(true);
  });
});

describe("scan", () => {
  it("globs: the base is the part before the first wildcard, and ** reaches into folders", () => {
    expect(globBase("images/**/*.png")).toEqual({ base: "images", pattern: "**/*.png" });
    expect(globBase("*.jpg")).toEqual({ base: ".", pattern: "*.jpg" });
    expect(globBase("../up/*.jpg").base).toBe("../up");
    const re = globToRegExp("**/*.{jpg,png}");
    expect(re.test("a/b/c.png")).toBe(true);
    expect(re.test("c.jpg")).toBe(true);
    expect(re.test("c.gif")).toBe(false);
    expect(globToRegExp("*.jpg").test("sub/a.jpg")).toBe(false);
  });

  it("a big folder is cut off and the answer says so", async () => {
    const dir = temp();
    for (let i = 0; i < 3000; i += 1) writeFileSync(path.join(dir, `f${i}.txt`), "x");
    const { policy } = await PathPolicy.create([dir], dir);
    const started = Date.now();
    const result = await scan(policy, ["."], { recursive: true, maxEntries: 1000 });
    expect(result.truncated).toBe(true);
    expect(result.entriesLooked).toBe(1000);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("a zero byte file and a file that is not a picture are not candidates", async () => {
    const dir = temp();
    writeFileSync(path.join(dir, "zero.jpg"), "");
    writeFileSync(path.join(dir, "text.jpg"), "hello hello hello");
    await picture(path.join(dir, "real.dat"));
    const { policy } = await PathPolicy.create([dir], dir);
    const result = await scan(policy, ["."], { recursive: true });
    expect(result.candidates.map((c) => path.basename(c.real))).toEqual(["real.dat"]);
  });
});

describe("reading a picture", () => {
  it("a picture replaced by a link to a file outside, between the check and the read, is not read", async () => {
    const dir = temp();
    const outside = temp();
    await picture(path.join(dir, "a.jpg"));
    await picture(path.join(outside, "secret.jpg"));
    const { policy } = await PathPolicy.create([dir], dir);
    const found = await scan(policy, ["a.jpg"], { recursive: false });
    const candidate = found.candidates[0]!;
    rmSync(candidate.real);
    try {
      symlinkSync(path.join(outside, "secret.jpg"), candidate.real, "file");
    } catch {
      return; // no permission for file links here
    }
    await expect(readPicture(policy, candidate.real, candidate.real)).rejects.toBeInstanceOf(FileProblem);
  });

  it("a picture replaced by another picture is read as that other file: what is sent is what was checked", async () => {
    const dir = temp();
    await picture(path.join(dir, "a.jpg"), 100, 100);
    await picture(path.join(dir, "b.jpg"), 50, 50);
    const { policy } = await PathPolicy.create([dir], dir);
    const candidate = (await scan(policy, ["a.jpg"], { recursive: false })).candidates[0]!;
    renameSync(path.join(dir, "b.jpg"), candidate.real + ".swap");
    rmSync(candidate.real);
    renameSync(candidate.real + ".swap", candidate.real);
    const { sniffed } = await readPicture(policy, candidate.real, candidate.real);
    expect(sniffed.width).toBe(50);
  });

  it("sniffing reads the content", () => {
    expect(sniffImage(new Uint8Array(40))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("<html><body>not a picture</body></html>"))).toBeNull();
  });
});

describe("names are data", () => {
  it("control and direction characters go, the length is limited", () => {
    expect(clean("a\nb\u202ec\u0007d")).toBe("a?b?c?d");
    expect(clean("x".repeat(500)).length).toBe(200);
  });
});
