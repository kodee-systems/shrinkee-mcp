import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "../src/version.js";

const read = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));

describe("version", () => {
  it("is the same everywhere it is written", () => {
    const registry = read("server.json");
    const written = [
      read("package.json").version,
      registry.version,
      registry.packages[0].version,
      read("claude-plugin/.claude-plugin/plugin.json").version,
      read(".claude-plugin/marketplace.json").plugins[0].version,
      read("gemini-extension.json").version,
      read(".cursor-plugin/plugin.json").version,
    ];
    expect(written).toEqual(written.map(() => SERVER_VERSION));
  });
});

// A directory installs what a manifest says, so each one names the exact version of the package.
describe("the manifests of the directories", () => {
  const { version } = read("package.json");
  // The last value is the variable with which each client names the project.
  const launchers = [
    ["gemini-extension.json", "${workspacePath}"],
    ["mcp.json", "${workspaceFolder}"],
  ] as const;

  it.each(launchers)("%s starts exactly this version and allows the project", (file, project) => {
    const { shrinkee } = read(file).mcpServers;
    expect(shrinkee.command).toBe("npx");
    expect(shrinkee.args).toEqual(["-y", `@shrinkee/mcp@${version}`, "--allow-dir", project]);
  });

  // The directory's check follows no variable in a command but the plugin's own folder: the server reads
  // the project from CLAUDE_PROJECT_DIR in its environment (tests/clients.test.ts).
  it("starts the plugin with exactly this version and no variable in the command", () => {
    const { shrinkee } = read("claude-plugin/.mcp.json").mcpServers;
    expect(shrinkee.command).toBe("npx");
    expect(shrinkee.args).toEqual(["-y", `@shrinkee/mcp@${version}`]);
  });

  it("keep the key out of the files and ask the client to store it safely", () => {
    const [setting] = read("gemini-extension.json").settings;
    expect(setting).toMatchObject({ envVar: "SHRINKEE_API_KEY", sensitive: true });
    // Without a saved key the server gets nothing, not the text of the placeholder.
    expect(read("gemini-extension.json").mcpServers.shrinkee.env).toEqual({ SHRINKEE_API_KEY: "${SHRINKEE_API_KEY:-}" });
    expect(read("mcp.json").mcpServers.shrinkee.env).toEqual({ SHRINKEE_API_KEY: "${SHRINKEE_API_KEY}" });
    expect(read(".cursor-plugin/plugin.json").variables.required).toEqual(["SHRINKEE_API_KEY"]);
  });

  it("show a logo that is in the repository", () => {
    const logo = read(".cursor-plugin/plugin.json").logo;
    expect(readFileSync(new URL(`../${logo}`, import.meta.url), "utf8")).toContain("<svg");
  });

  it("fit the limits of the registry", () => {
    const registry = read("server.json");
    expect(registry.description.length).toBeLessThanOrEqual(100);
    expect(registry.name).toBe(read("package.json").mcpName);
  });

  it("name a maintainer for Glama", () => {
    expect(read("glama.json").maintainers).toEqual(["KovacJan"]);
  });

  it("list a version in the registry only when npm has it, with a checked publisher", () => {
    const workflow = readFileSync(new URL("../.github/workflows/registry.yml", import.meta.url), "utf8");
    expect(workflow).toMatch(/npm view "@shrinkee\/mcp@\$CONFIRM" version[\s\S]*login github-oidc[\s\S]*mcp-publisher publish/);
    expect(workflow).toMatch(/PUBLISHER_SHA256: [0-9a-f]{64}\s[\s\S]*sha256sum --check/);
    expect(workflow.match(/^permissions:\r?\n(?: {2}.*\r?\n)+/m)?.[0].trim().split(/\r?\n/)).toEqual(["permissions:", "  id-token: write"]);
  });
});
