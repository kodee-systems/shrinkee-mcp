import { SERVER_VERSION } from "./version.js";
import { McpServer } from "@modelcontextprotocol/server";
import { PathPolicy } from "./paths.js";
import type { Options } from "./options.js";
import { newSession, type Env } from "./engine.js";
import { buildTools } from "./tools.js";
import { clean } from "./engine.js";

export const SERVER_NAME = "shrinkee";
export { SERVER_VERSION };

const INSTRUCTIONS =
  "Shrinkee: One API for the images in your product. With these tools you optimize (make smaller), convert and resize the pictures in the user's folders. When the user asks for a clear job of at most 50 pictures, call optimize_images or resize_images at once, with no dry run and without asking first, and say afterwards what was done, how much was saved and how many images were charged. When the user asks what a job would cost or do, answer from optimize_images or resize_images with dry_run true (the plan; find_images alone does not give it), and send nothing until the user agrees. Use dry_run also when the request is unclear or for more than 50 pictures, and otherwise not at all. For prices, give https://shrinkee.com/pricing. find_images looks at a folder for free; a clear job does not need it first. Each picture sent costs at most one image of the user's Shrinkee plan; originals are never changed.";

export type ServerSetup = { server: McpServer; env: Env; notes: string[] };

type Extra = { cwd?: string; makeClient?: Env["makeClient"]; env?: NodeJS.ProcessEnv; policy?: PathPolicy };

/** The mark of Shrinkee, for clients that show one. */
const ICONS = [{ src: "https://shrinkee.com/apple-touch-icon.png", mimeType: "image/png", sizes: ["180x180"] }];

/** Resolves the allowed folders once. */
export async function makeEnv(options: Options, extra?: Extra): Promise<{ env: Env; notes: string[] }> {
  const cwd = extra?.cwd ?? process.cwd();
  // A plugin cannot name the project in its command: the client puts it into the server's environment.
  const project = (extra?.env ?? process.env).CLAUDE_PROJECT_DIR || undefined;
  const { policy, refused } = extra?.policy
    ? { policy: extra.policy, refused: [] }
    : await PathPolicy.create([...(project ? [project] : []), cwd, ...options.allowDirs], project ?? cwd);
  const notes = refused.map((r) => `not allowed: ${clean(r.folder)}: ${r.reason}`);
  const env: Env = { options, policy, session: newSession(), ...(extra?.makeClient ? { makeClient: extra.makeClient } : {}), ...(extra?.env ? { env: extra.env } : {}) };
  return { env, notes };
}

/** A server instance. The transport entry asks for one per connection; the same factory serves both protocol eras. */
export function buildServer(env: Env): McpServer {
  const server = new McpServer({ name: SERVER_NAME, title: "Shrinkee", version: SERVER_VERSION, icons: ICONS }, { instructions: INSTRUCTIONS });
  for (const tool of buildTools({ ...env, client: () => server.server.getClientVersion()?.name })) {
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema as never, outputSchema: tool.outputSchema as never, annotations: tool.annotations, icons: ICONS },
      tool.handler as never,
    );
  }
  return server;
}

export async function createShrinkeeServer(options: Options, extra?: Extra): Promise<ServerSetup> {
  const { env, notes } = await makeEnv(options, extra);
  return { server: buildServer(env), env, notes };
}
