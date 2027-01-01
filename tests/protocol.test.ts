import { describe, expect, it } from "vitest";
import path from "node:path";
import { connect, picture, project } from "./helpers.js";

describe.each(["legacy", "modern"] as const)("the server speaks to a %s client", (era) => {
  it("lists four tools with annotations and answers check_account without a key", async () => {
    const cwd = project();
    const { client } = await connect({ cwd, era });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["check_account", "find_images", "optimize_images", "resize_images"]);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({ title: expect.any(String), readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean), openWorldHint: expect.any(Boolean) });
      expect(tool.outputSchema, tool.name).toBeTruthy();
    }
    const account = await client.callTool({ name: "check_account", arguments: {} });
    expect(account.isError).toBe(true);
    expect(JSON.stringify(account.content)).toContain("SHRINKEE_API_KEY");
    await client.close();
  });

  it("every answer matches the output schema, as a client that lists the tools first checks it", async () => {
    const cwd = project();
    await picture(path.join(cwd, "photos", "a.jpg"));
    const { client } = await connect({ cwd, era });
    await client.listTools();
    const calls: Array<[string, Record<string, unknown>]> = [
      ["find_images", { paths: ["photos"] }],
      ["find_images", { paths: ["nothing-here"] }],
      ["optimize_images", { paths: ["photos"], dry_run: true }],
      ["optimize_images", { paths: ["photos"] }],
      ["optimize_images", { paths: ["../outside"] }],
      ["resize_images", { paths: ["photos"], width: 100, dry_run: true }],
      ["resize_images", { paths: ["photos"] }],
      ["check_account", {}],
    ];
    for (const [name, args] of calls) {
      const answer = await client.callTool({ name, arguments: args });
      expect(answer.structuredContent, `${name} ${JSON.stringify(args)}`).toBeTruthy();
      expect(Object.keys(answer.structuredContent as object), name).not.toContain("is_error");
    }
    await client.close();
  });
});
