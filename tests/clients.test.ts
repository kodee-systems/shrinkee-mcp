import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { folderAdvice } from "../src/clients.js";
import { keyProblem, parseArgs, resolveApiKey } from "../src/options.js";
import { PathPolicy } from "../src/paths.js";
import { connect, picture, project } from "./helpers.js";

const text = (result: unknown) => (result as { content: Array<{ text: string }> }).content.map((c) => c.text).join("\n");

describe("a client that starts the server outside the project", () => {
  const home = async (allowed: string[], run: (client: Awaited<ReturnType<typeof connect>>["client"]) => Promise<void>) => {
    const { client } = await connect({ cwd: homedir(), args: allowed.flatMap((dir) => ["--allow-dir", dir]), env: { XDG_CONFIG_HOME: path.join(allowed[0]!, ".no-config") } });
    try {
      await run(client);
    } finally {
      await client.close();
    }
  };
  const find = async (client: Awaited<ReturnType<typeof connect>>["client"], file: string) => {
    const result = await client.callTool({ name: "find_images", arguments: { paths: [file] } });
    expect(result.isError, text(result)).not.toBe(true);
    return result.structuredContent as { found: number; largest: Array<{ path: string; width?: number }> };
  };

  it("resolves a relative path in the one folder it allows", async () => {
    const dir = project();
    await picture(path.join(dir, "assets", "a.png"));
    await home([dir], async (client) => {
      expect((await find(client, "assets")).found).toBe(1);
      const plan = await client.callTool({ name: "optimize_images", arguments: { paths: ["assets"], output_dir: "out", dry_run: true } });
      expect(plan.isError, text(plan)).not.toBe(true);
    });
  });

  it("resolves a relative path in the first of two allowed folders, also when both have it", async () => {
    const first = project();
    const second = project();
    await picture(path.join(first, "assets", "same.png"), 320, 240);
    await picture(path.join(second, "assets", "same.png"), 640, 480);
    await picture(path.join(second, "other", "only.png"), 64, 64);
    await home([first, second], async (client) => {
      const found = await find(client, "assets/same.png");
      expect(found.found).toBe(1);
      expect(found.largest[0]!.width).toBe(320);
      // What is only in the second folder is named with its full path.
      expect((await find(client, path.join(second, "other"))).found).toBe(1);
    });
    await home([second, first], async (client) => {
      expect((await find(client, "assets/same.png")).largest[0]!.width).toBe(640);
    });
  });

  // The plugin has no --allow-dir: the client puts the project into CLAUDE_PROJECT_DIR.
  it.each([
    ["the home folder", () => homedir()],
    ["another folder, as a plugin's own", () => project()],
  ])("allows the project named in CLAUDE_PROJECT_DIR when started in %s", async (_name, folder) => {
    const dir = project();
    await picture(path.join(dir, "assets", "a.png"));
    const { client } = await connect({ cwd: folder(), env: { CLAUDE_PROJECT_DIR: dir, XDG_CONFIG_HOME: path.join(dir, ".no-config") } });
    try {
      expect((await find(client, "assets")).found).toBe(1);
    } finally {
      await client.close();
    }
  });

  it.each(["${workspaceFolder}", "${CLAUDE_PROJECT_DIR}", "/work/${workspacePath}"])("refuses the unreplaced %s with a reason, not as a folder", async (value) => {
    const dir = project();
    const { policy, refused } = await PathPolicy.create([value], dir);
    expect(policy.roots).toEqual([]);
    expect(refused).toEqual([{ folder: value, reason: "the client did not replace this variable with a folder" }]);
    expect(parseArgs(["--allow-dir", value], {}).allowDirs).toEqual([value]);
  });

  it("does not send an unreplaced key, and says what happened", async () => {
    const env = { SHRINKEE_API_KEY: "${env:SHRINKEE_API_KEY}", XDG_CONFIG_HOME: path.join(project(), "none") };
    expect(await resolveApiKey(env)).toEqual({ key: null, source: "none" });
    expect(keyProblem(env)).toContain("the client did not replace it");
    expect(keyProblem({ SHRINKEE_API_KEY: "" })).toBe("");
  });

  it.each([
    ["cursor-vscode", '"--allow-dir", "${workspaceFolder}"', "Grok Build (formerly Cursor)"],
    ["grok-build", '"--allow-dir", "${workspaceFolder}"', "Grok Build (formerly Cursor)"],
    ["claude-code", "claude mcp add", "Claude Code"],
    ["claude-ai", "claude_desktop_config.json", "Claude Desktop"],
    ["Visual Studio Code", ".mcp.json", "VS Code"],
    ["codex-mcp-client", "config.toml", "Codex"],
    ["gemini-cli-mcp-client", "settings.json", "Gemini CLI"],
    ["Grok", "--allow-dir <folder>", "server's arguments"],
    ["something else", "--allow-dir <folder>", "server's arguments"],
  ])("tells %s the line to add", (name, line, where) => {
    expect(folderAdvice(name)).toContain(line);
    expect(folderAdvice(name)).toContain(where);
  });

  it("puts that line into the answer when no folder is allowed", async () => {
    const dir = project();
    writeFileSync(path.join(dir, "note.txt"), "");
    const { client } = await connect({ cwd: homedir(), env: { XDG_CONFIG_HOME: path.join(dir, ".no-config") } });
    try {
      for (const name of ["find_images", "optimize_images"]) {
        const result = await client.callTool({ name, arguments: { paths: ["."] } });
        expect(result.isError).toBe(true);
        // The test client calls itself shrinkee-mcp-test, which no rule knows.
        expect(text(result)).toContain("Add --allow-dir <folder> to the server's arguments");
      }
    } finally {
      await client.close();
    }
  });
});
