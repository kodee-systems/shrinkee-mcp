import { open } from "node:fs/promises";
import { SERVER_VERSION } from "./version.js";
import { ShrinkeeApiError, ShrinkeeClient } from "@shrinkee/sdk";
import * as z from "zod/v4";
import { adviceFor, clean, displayPath, run, type CommonArgs, type Env, type Operation, type RunResult } from "./engine.js";
import { writeOutput, exists } from "./files.js";
import { keyProblem, resolveApiKey } from "./options.js";
import { folderAdvice } from "./clients.js";
import { besideItsOriginal, scan } from "./scan.js";
import { sniffImage } from "./sniff.js";

const formats = z.enum(["webp", "avif", "jpeg", "png", "jxl"]);

const common = {
  paths: z.array(z.string().min(1).max(1024)).min(1).max(200).describe("Files, folders or globs (images/**/*.png). Relative to the project folder."),
  recursive: z.boolean().optional().describe("Go into subfolders. Default true."),
  output_dir: z.string().max(1024).optional().describe("Write results here, not next to the originals; subfolders of a named folder are kept. A relative path starts at the project folder, not at the folder of the pictures. An allowed folder."),
  suffix: z.string().max(32).optional().describe("Added to output names. Default .min or .resized."),
  overwrite: z.boolean().optional().describe("Replace existing outputs. Refused unless the server has --allow-overwrite."),
  dry_run: z.boolean().optional().describe("Plan only: sends nothing, costs nothing."),
  max_images: z.number().int().min(1).max(100000).optional().describe("Needed for more than 50 images: the number the user agreed to. Smaller does only the first ones."),
  report_file: z.string().max(1024).optional().describe("Also write the full file list as JSON here (allowed folder). Only if the user asks."),
};

const loose = z.record(z.string(), z.unknown());

export const runOutput = z.object({
  status: z.enum(["done", "partial", "dry_run", "needs_confirmation", "nothing_to_do", "stopped", "error"]),
  message: z.string(),
  summary: z.record(z.string(), z.number()).describe("found, processed, kept_original, skipped_existing, failed, images_charged, bytes_before, bytes_after, saved_percent"),
  files: z.array(loose).describe("At most 20: input, output, bytes_before, bytes_after, saved_percent, kept_original"),
  files_omitted: z.number(),
  failures: z.array(loose).describe("At most 20: input, code, message"),
  failures_omitted: z.number().optional(),
  skipped: z.array(loose),
  not_found: z.array(z.string()),
  output_dir: z.string().optional(),
  report_file: z.string().optional(),
  next_step: z.string().optional(),
});

const sizeChange = (saved: number) => (saved < 0 ? `${-saved}% larger` : `${saved}% saved`);

export function textOf(result: RunResult): string {
  const lines = [result.message];
  for (const f of result.files) {
    if (f.status) lines.push(`- ${f.input}: ${f.status}`);
    else if (f.kept_original) lines.push(`- ${f.input}: kept as it was (${f.bytes_before} bytes), not charged`);
    else if (f.output) lines.push(`- ${f.input} -> ${f.output}: ${f.bytes_before} -> ${f.bytes_after} bytes (${sizeChange(f.saved_percent ?? 0)})`);
    else lines.push(`- ${f.input}: ${f.bytes_before} bytes`);
  }
  if (result.files_omitted > 0) lines.push(`... and ${result.files_omitted} more (counted in the totals).`);
  for (const f of result.failures) lines.push(`! ${f.input}: ${f.code}: ${f.message}`);
  if (result.failures_omitted) lines.push(`! ... and ${result.failures_omitted} more failures.`);
  // Outputs of earlier runs are left out of a folder all the time; they are only worth a line when nothing else is there.
  const left = result.skipped.filter((s) => result.summary.found === 0 || !s.reason.startsWith("looks like an output"));
  for (const s of left.slice(0, 10)) lines.push(`- left out ${s.path}: ${s.reason}`);
  for (const p of result.not_found.slice(0, 10)) lines.push(`- not found: ${p}`);
  if (result.next_step) lines.push(`Next: ${result.next_step}`);
  return lines.join("\n");
}

const LISTED = 20;

/** The answer lists the first files only; a report file has all of them. */
function shortened(result: RunResult): RunResult {
  const more = result.failures.length - LISTED;
  return { ...result, files: result.files.slice(0, LISTED), files_omitted: Math.max(0, result.files.length - LISTED), failures: result.failures.slice(0, LISTED), ...(more > 0 ? { failures_omitted: more } : {}) };
}

async function withReport(env: Env, args: CommonArgs, result: RunResult, all: unknown): Promise<RunResult> {
  if (!args.report_file || result.status === "dry_run" || result.status === "needs_confirmation") return result;
  const checked = await env.policy.check(args.report_file);
  if (!checked.ok) return { ...result, message: `${result.message} The report file was not written: ${checked.reason}.` };
  if (!checked.real.toLowerCase().endsWith(".json")) return { ...result, message: `${result.message} The report file was not written: the name must end in .json.` };
  if ((await exists(checked.real)) && !(args.overwrite && env.options.allowOverwrite)) {
    return { ...result, message: `${result.message} The report file was not written: it exists.` };
  }
  try {
    await writeOutput(checked.real, new TextEncoder().encode(JSON.stringify(all, null, 2)), Boolean(args.overwrite && env.options.allowOverwrite));
    return { ...result, report_file: displayPath(env.policy, checked.real) };
  } catch {
    return { ...result, message: `${result.message} The report file could not be written.` };
  }
}

type Ctx = { mcpReq?: { _meta?: { progressToken?: string | number }; signal?: AbortSignal; notify?: (n: unknown) => Promise<void> } } | undefined;

function progressOf(ctx: Ctx) {
  const token = ctx?.mcpReq?._meta?.progressToken;
  return (done: number, total: number, message: string) => {
    if (token === undefined || !ctx?.mcpReq?.notify) return;
    void ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken: token, progress: done, ...(total > 0 ? { total } : {}), message } }).catch(() => undefined);
  };
}

export const WRITING_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  handler: (args: never, ctx: Ctx) => Promise<{ content: Array<{ type: "text"; text: string }>; structuredContent: Record<string, unknown>; isError?: boolean }>;
};

function asResult(result: RunResult) {
  // `is_error` is for the server's own use (it becomes `isError`); the output schema does not have it, and a client that checks the answer against the schema would refuse it.
  const { is_error: _isError, ...structured } = result;
  return { content: [{ type: "text" as const, text: textOf(result) }], structuredContent: structured as unknown as Record<string, unknown>, ...(result.is_error ? { isError: true } : {}) };
}

/** A client stops waiting after about a minute. The look at a folder answers well before that, and says when it is partial. */
export const FIND_BUDGET_MS = 20_000;

export function buildTools(env: Env): ToolDef[] {
  const optimizeInput = z.object({
    ...common,
    format: formats.optional().describe("Output format. Omit to keep each picture's own. webp suits the web."),
    quality: z.number().int().min(1).max(100).optional().describe("1-100, default 75."),
    max_width: z.number().int().min(16).max(16384).optional().describe("Shrink wider pictures to this (never enlarges)."),
    max_height: z.number().int().min(16).max(16384).optional().describe("Same for the height."),
  });
  const resizeInput = z.object({
    ...common,
    width: z.number().int().min(16).max(16384).optional().describe("Target width in pixels."),
    height: z.number().int().min(16).max(16384).optional().describe("Target height in pixels."),
    resize_mode: z.enum(["fit", "cover", "contain", "inside", "outside"]).optional().describe("Default fit (keeps proportions)."),
    format: formats.optional().describe("Output format. Omit to keep each picture's own."),
    quality: z.number().int().min(1).max(100).optional().describe("1-100, default 75."),
  });
  const findInput = z.object({
    paths: z.array(z.string().min(1).max(1024)).min(1).max(200).describe("Folders, files or globs to look at."),
    recursive: z.boolean().optional().describe("Go into subfolders. Default true."),
  });
  const findOutput = z.object({
    found: z.number(),
    total_bytes: z.number(),
    by_format: z.record(z.string(), z.object({ count: z.number(), bytes: z.number() })),
    largest: z.array(z.object({ path: z.string(), bytes: z.number(), format: z.string(), width: z.number().optional(), height: z.number().optional() })),
    max_images_charged_if_optimized: z.number(),
    folders_skipped: z.number(),
    skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
    not_found: z.array(z.string()),
    truncated: z.boolean(),
    partial: z.boolean().describe("true when the folder was not looked at completely: every number is then at least this much"),
    stopped_because: z.enum(["time", "entries"]).optional(),
    entries_looked: z.number(),
    message: z.string(),
  });
  const accountOutput = z.object({ valid: z.boolean(), workspace: z.string().optional(), workspace_id: z.string().optional(), key_source: z.string(), message: z.string(), next_step: z.string().optional() });

  const run_ = async (operation: Operation, args: CommonArgs, ctx: Ctx) => {
    const result = await run(env, operation, args, progressOf(ctx), ctx?.mcpReq?.signal);
    const full = await withReport(env, args, result, result);
    return asResult(shortened(full));
  };

  return [
    {
      name: "find_images",
      title: "Find images",
      description: "List the pictures in a folder: how many, formats, total size and the largest ones, from the files only (free, nothing is sent). Use it when the user asks what a folder holds; a clear job of optimizing or resizing does not need it first. For what a job would cost, use dry_run of optimize_images or resize_images. It does not change anything.",
      inputSchema: findInput,
      outputSchema: findOutput,
      annotations: { title: "Find images", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      handler: (async (args: z.infer<typeof findInput>, ctx: Ctx) => {
        if (env.policy.roots.length === 0) {
          const out = { found: 0, total_bytes: 0, by_format: {}, largest: [], max_images_charged_if_optimized: 0, folders_skipped: 0, skipped: [], not_found: [], truncated: false, partial: false, entries_looked: 0, message: `No folder is allowed: the client started the server in a folder that is never allowed. Tell the user: ${folderAdvice(env.client?.())}` };
          return { content: [{ type: "text" as const, text: out.message }], structuredContent: out, isError: true };
        }
        const report = progressOf(ctx);
        const found = await scan(env.policy, args.paths, {
          recursive: args.recursive ?? true,
          budgetMs: FIND_BUDGET_MS,
          now: env.now,
          onProgress: (looked, pictures) => report(looked, 0, `${looked} entries looked at, ${pictures} picture(s) so far`),
        });
        const by: Record<string, { count: number; bytes: number }> = {};
        let total = 0;
        for (const c of found.candidates) {
          const entry = (by[c.kind] ??= { count: 0, bytes: 0 });
          entry.count += 1;
          entry.bytes += c.size;
          total += c.size;
        }
        const top = [...found.candidates].sort((a, b) => b.size - a.size).slice(0, 10);
        const largest = [];
        for (const c of top) {
          let dims: { width?: number; height?: number } = {};
          try {
            const handle = await open(c.real, "r");
            try {
              const head = new Uint8Array(Math.min(c.size, 262144));
              const { bytesRead } = await handle.read(head, 0, head.length, 0);
              const sniffed = sniffImage(head.subarray(0, bytesRead));
              if (sniffed?.width && sniffed.height) dims = { width: sniffed.width, height: sniffed.height };
            } finally {
              await handle.close();
            }
          } catch {
            /* no size */
          }
          largest.push({ path: displayPath(env.policy, c.real), bytes: c.size, format: c.kind, ...dims });
        }
        const partial = found.stoppedBecause !== null;
        const count = found.candidates.length;
        let earlier = 0;
        for (const c of found.candidates) if (await besideItsOriginal(c.real)) earlier += 1;
        const toPay = count - earlier;
        const results = earlier ? ` ${earlier} of them are results of earlier runs.` : "";
        const narrow = 'To get the full answer, ask for a part of it: name a subfolder, use a glob such as "folder/**/*.jpg", or set recursive to false, and look at one folder at a time.';
        const message = partial
          ? found.stoppedBecause === "time"
            ? `PARTIAL answer: the look ended after ${FIND_BUDGET_MS / 1000} seconds with ${found.entriesLooked} entries looked at. ${count} picture(s), ${total} bytes so far; the real numbers are larger. ${narrow}`
            : `PARTIAL answer: only the first ${found.entriesLooked} entries were looked at. ${count} picture(s), ${total} bytes so far; the real numbers are larger. ${narrow}`
          : count === 0
            ? "No pictures found."
            : `${count} picture(s), ${total} bytes.${results} Optimizing the folder would charge at most ${toPay} image(s).`;
        const out = { found: found.candidates.length, total_bytes: total, by_format: by, largest, max_images_charged_if_optimized: toPay, folders_skipped: 0, skipped: found.skipped.slice(0, 20).map((s) => ({ path: clean(s.path), reason: s.reason })), not_found: found.notFound.slice(0, 20).map((p) => clean(p)), truncated: found.truncated, partial, ...(found.stoppedBecause ? { stopped_because: found.stoppedBecause } : {}), entries_looked: found.entriesLooked, message };
        const text = [message, ...Object.entries(by).map(([k, v]) => `- ${k}: ${v.count} file(s), ${v.bytes} bytes`), ...largest.map((l) => `  largest: ${l.path} ${l.format} ${l.bytes} bytes${l.width ? ` ${l.width}x${l.height}` : ""}`)].join("\n");
        const outside = found.skipped.some((x) => x.reason.includes("outside the allowed"));
        const note = outside ? `\nA path is outside the allowed folders (${env.policy.describe().map((r) => clean(r)).join(", ")}). Use paths inside them, or ask the user to start the server with --allow-dir.` : "";
        return { content: [{ type: "text" as const, text: text + note }], structuredContent: out, ...(found.candidates.length === 0 && (outside || found.notFound.length > 0) ? { isError: true } : {}) };
      }) as unknown as ToolDef["handler"],
    },
    {
      name: "optimize_images",
      title: "Optimize images",
      description: "Optimize (make smaller) and convert pictures on the user's computer with the Shrinkee API: files, folders or globs. format converts, for example HEIC photos to jpeg or anything to webp or avif (without it HEIC, TIFF and GIF become JPEG); max_width and max_height limit the size. Costs 1 image per picture sent; a picture that cannot be made smaller is returned as it was and is not charged. Originals are never changed: the result is written next to them (name.min.webp) or in output_dir. More than 50 images need max_images. For a clear request of at most 50 pictures, call it at once without dry_run; use dry_run when the user asks what it would cost or do, or the request is unclear. For an exact size use resize_images.",
      inputSchema: optimizeInput,
      outputSchema: runOutput,
      annotations: { title: "Optimize images", ...WRITING_ANNOTATIONS },
      handler: (async (args: z.infer<typeof optimizeInput>, ctx: Ctx) => {
        const { format, quality, max_width, max_height, ...rest } = args;
        return run_({ kind: "optimize", params: { format, quality, maxWidth: max_width, maxHeight: max_height } }, rest, ctx);
      }) as unknown as ToolDef["handler"],
    },
    {
      name: "resize_images",
      title: "Resize images",
      description: "Resize pictures to a given width and/or height with the Shrinkee API, e.g. thumbnails: files, folders or globs. Costs 1 image per picture sent; when the format and the size stay the same and the picture cannot be made smaller, the original bytes are written under the new name and it is not charged. Originals are never changed: results go next to them (name.resized.webp) or in output_dir. For a clear request of at most 50 pictures, call it at once without dry_run. More than 50 images need max_images; dry_run lists the plan for free. To only make files smaller without a fixed size use optimize_images.",
      inputSchema: resizeInput,
      outputSchema: runOutput,
      annotations: { title: "Resize images", ...WRITING_ANNOTATIONS },
      handler: (async (args: z.infer<typeof resizeInput>, ctx: Ctx) => {
        const { width, height, resize_mode, format, quality, ...rest } = args;
        if (width === undefined && height === undefined) {
          const result: RunResult = { status: "error", message: "Give width, height or both.", summary: { found: 0, processed: 0, kept_original: 0, skipped_existing: 0, failed: 0, images_charged: 0, bytes_before: 0, bytes_after: 0, saved_percent: 0 }, files: [], files_omitted: 0, failures: [], skipped: [], not_found: [], is_error: true, next_step: "Call again with width, height or both." };
          return asResult(result);
        }
        return run_({ kind: "resize", params: { width, height, resizeMode: resize_mode, format, quality } }, rest, ctx);
      }) as unknown as ToolDef["handler"],
    },
    {
      name: "check_account",
      title: "Check the Shrinkee account",
      description: "Check that the Shrinkee API key works and name its workspace. Free, no image is processed. Use it when the user asks whether Shrinkee is set up, or after an error about the key.",
      inputSchema: z.object({}),
      outputSchema: accountOutput,
      annotations: { title: "Check the Shrinkee account", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      handler: (async () => {
        const key = await resolveApiKey(env.env ?? process.env);
        const reply = (out: z.infer<typeof accountOutput>, isError = false) => ({ content: [{ type: "text" as const, text: [out.message, out.next_step ? `Next: ${out.next_step}` : ""].filter(Boolean).join("\n") }], structuredContent: out as unknown as Record<string, unknown>, ...(isError ? { isError: true } : {}) });
        if (!key.key) {
          return reply({ valid: false, key_source: "none", message: `No API key is set.${keyProblem(env.env ?? process.env)}`, next_step: "Tell the user to get a key at https://shrinkee.com/dashboard/api and give it to this server as SHRINKEE_API_KEY (see the README of @shrinkee/mcp)." }, true);
        }
        try {
          const client = env.makeClient ? env.makeClient(key.key) : new ShrinkeeClient({ apiKey: key.key, userAgent: `shrinkee-mcp/${SERVER_VERSION}`, ...(env.options.baseUrl ? { baseUrl: env.options.baseUrl } : {}) });
          const who = await client.whoami();
          return reply({ valid: true, workspace: clean(who.workspaceName), workspace_id: clean(who.workspaceId, 80), key_source: key.source, message: `The key works. Workspace: ${clean(who.workspaceName)}. An account without API billing has 100 free images a month; this check cannot see how many are left.` });
        } catch (error) {
          if (error instanceof ShrinkeeApiError) return reply({ valid: false, key_source: key.source, message: `The API answered ${error.status} ${clean(error.code, 60)}: ${clean(error.message)}`, next_step: adviceFor(error) }, true);
          return reply({ valid: false, key_source: key.source, message: "The API could not be reached.", next_step: "Check the connection and call again." }, true);
        }
      }) as unknown as ToolDef["handler"],
    },
  ];
}
