import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { SERVER_VERSION } from "./version.js";
import { ShrinkeeApiError, ShrinkeeClient, type ManyInput, type ManyResult } from "@shrinkee/sdk";
import { exists, FileProblem, readPicture, writeOutput } from "./files.js";
import { PathPolicy } from "./paths.js";
import { scan, type Candidate } from "./scan.js";
import { OUTPUT_EXTENSION } from "./sniff.js";
import type { Options } from "./options.js";
import { keyProblem, resolveApiKey } from "./options.js";
import { folderAdvice } from "./clients.js";

export const CONFIRM_ABOVE = 50;
const OUTPUT_EXTENSIONS = [...new Set(Object.values(OUTPUT_EXTENSION))];
/** The longest file name the usual file systems take. */
const MAX_NAME_BYTES = 255;
const FOLD_CASE = process.platform === "win32" || process.platform === "darwin";

/** Names of files are data from outside: control and direction characters go, the length is limited. */
export function clean(text: string, max = 200): string {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "?");
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

export type Operation = { kind: "optimize"; params: { format?: string; quality?: number; maxWidth?: number; maxHeight?: number } } | { kind: "resize"; params: { format?: string; quality?: number; width?: number; height?: number; resizeMode?: string } };

export type CommonArgs = {
  paths: string[];
  recursive?: boolean;
  output_dir?: string;
  suffix?: string;
  overwrite?: boolean;
  dry_run?: boolean;
  max_images?: number;
  report_file?: string;
};

export type FileLine = { input: string; output?: string; bytes_before: number; bytes_after?: number; saved_percent?: number; kept_original?: boolean; status?: string };
export type Failure = { input: string; code: string; message: string };

export type RunResult = {
  status: "done" | "partial" | "dry_run" | "needs_confirmation" | "nothing_to_do" | "stopped" | "error";
  message: string;
  summary: {
    found: number;
    processed: number;
    kept_original: number;
    skipped_existing: number;
    failed: number;
    images_charged: number;
    bytes_before: number;
    bytes_after: number;
    saved_percent: number;
  };
  files: FileLine[];
  files_omitted: number;
  failures: Failure[];
  skipped: Array<{ path: string; reason: string }>;
  not_found: string[];
  failures_omitted?: number;
  output_dir?: string;
  report_file?: string;
  next_step?: string;
  is_error: boolean;
};

export type Progress = (done: number, total: number, message: string) => void;

/** What the calls of one server run know about each other. */
export type Session = {
  /** Pictures sent, or about to be sent, against --max-images-per-session. */
  sent: number;
  /** Outputs a running call is working on. */
  busy: Set<string>;
  /** Pictures the API could not make smaller: nothing was written for them, so only this remembers. */
  kept: Set<string>;
};

export const newSession = (): Session => ({ sent: 0, busy: new Set(), kept: new Set() });

export type Env = {
  options: Options;
  policy: PathPolicy;
  session: Session;
  /** Test hook: a client made by the caller. */
  makeClient?: (key: string) => ShrinkeeClient;
  env?: NodeJS.ProcessEnv;
  /** The name the connected client gave itself. */
  client?: () => string | undefined;
  /** Test hook: the clock the time budget of find_images reads. */
  now?: () => number;
};

const empty = (): RunResult["summary"] => ({ found: 0, processed: 0, kept_original: 0, skipped_existing: 0, failed: 0, images_charged: 0, bytes_before: 0, bytes_after: 0, saved_percent: 0 });

export function displayPath(policy: PathPolicy, real: string): string {
  const rel = path.relative(policy.base, real);
  return clean(rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : real);
}

function percent(before: number, after: number): number {
  return before > 0 ? Math.round(((before - after) / before) * 1000) / 10 : 0;
}

/** What the model should do next, by what went wrong. */
export function adviceFor(error: ShrinkeeApiError): string {
  const code = error.code;
  if (error.status === 401) return "The API key was refused. Check SHRINKEE_API_KEY; a new key is at https://shrinkee.com/dashboard/api.";
  if (code === "API_FREE_LIMIT_REACHED") {
    const { limit, resets_at: resets } = error.details;
    const count = typeof limit === "number" ? `${limit} ` : "";
    const again = typeof resets === "string" ? ` on ${clean(resets.slice(0, 10), 10)} (UTC)` : " next month";
    return `The ${count}free images of this month are used up; they start again${again}. Tell the user: to process more now, turn on API billing at https://shrinkee.com/dashboard/api.`;
  }
  if (error.status === 402) {
    return code === "PAYMENT_METHOD_REQUIRED"
      ? "The account has no payment card. Add one in the billing page of the dashboard: https://shrinkee.com/dashboard/billing."
      : "The key's workspace has no API billing. Turn it on at https://shrinkee.com/dashboard/api, then call again.";
  }
  if (code === "API_EMAIL_NOT_CONFIRMED") return "The e-mail address of the account is not confirmed, so the free images have not started. Ask the user to confirm it (https://shrinkee.com/dashboard/api sends the mail again), then call again.";
  if (code === "API_FREE_IP_LIMIT_REACHED" || code === "API_FREE_DAILY_LIMIT_REACHED") return "Free images are stopped for today. Tell the user: try again tomorrow (UTC), or turn on API billing at https://shrinkee.com/dashboard/api.";
  if (error.status === 403) return "This key may not do that. Use a key of a workspace that has API access.";
  if (error.status === 413) return "The file is too large for the API (50 MiB).";
  if (error.status === 415 || error.status === 422) return "The API could not read this file as a picture. Skip it.";
  if (code === "DAILY_CAP_REACHED") return "The daily safety limit of the API is reached. Tell the user: it starts again tomorrow (00:00 UTC). See https://shrinkee.com/docs/safety-caps.";
  if (error.status === 429) return `The rate limit was reached. Wait ${error.retryAfter ?? 30} seconds and call again; finished files are skipped.`;
  if (error.status === 0 || error.status >= 500) return "The API or the connection failed. Call again later; finished files are skipped and not charged twice.";
  return "See the message.";
}

function outputBase(candidate: Candidate, outputDir: string | undefined, suffix: string): { dir: string; stem: string } {
  const stem = path.basename(candidate.real, path.extname(candidate.real)) + suffix;
  if (!outputDir) return { dir: path.dirname(candidate.real), stem };
  // The layout below the named folder is kept; a file that was named goes right into the output folder.
  const within = path.relative(candidate.from, path.dirname(candidate.real));
  return { dir: path.join(outputDir, within), stem };
}

/** The extension the API's answer is expected to have: the asked format, else the input's own. */
function expectedExtension(candidate: Candidate, format: string | undefined): string {
  const kind = format ?? (["png", "webp", "avif", "jxl"].includes(candidate.kind) ? candidate.kind : "jpeg");
  return OUTPUT_EXTENSION[`image/${kind}`]!;
}

/**
 * The names a result of this call can have. The API may answer in another format than the expected one; that
 * result keeps the expected extension in its name (photo.min.avif.png), so that the next call finds it.
 */
function outputName(stem: string, expected: string, got: string = expected): string {
  return got === expected ? stem + expected : stem + expected + got;
}

async function existingOutput(dir: string, stem: string, expected: string): Promise<string | undefined> {
  for (const got of [expected, ...OUTPUT_EXTENSIONS.filter((e) => e !== expected)]) {
    const file = path.join(dir, outputName(stem, expected, got));
    if (await exists(file)) return file;
  }
  return undefined;
}

const fold = (file: string): string => (FOLD_CASE ? file.toLowerCase() : file);

type Plan = { candidate: Candidate; input: string; dir: string; stem: string; expected: string; key: string; keptKey: string };

export async function run(env: Env, operation: Operation, args: CommonArgs, progress: Progress, signal: AbortSignal | undefined): Promise<RunResult> {
  const { options, policy, session } = env;
  const summary = empty();
  const base: RunResult = { status: "done", message: "", summary, files: [], files_omitted: 0, failures: [], skipped: [], not_found: [], is_error: false };
  const refuse = (message: string, next_step: string): RunResult => ({ ...base, status: "error", is_error: true, message, next_step });
  const suffix = args.suffix ?? (operation.kind === "optimize" ? ".min" : ".resized");
  if (!/^[A-Za-z0-9._-]{0,32}$/.test(suffix) || suffix.includes("..")) {
    return refuse("suffix may only hold letters, digits, '.', '_' and '-' (at most 32).", "Call again with a simple suffix such as .min.");
  }
  if (args.overwrite && !options.allowOverwrite) {
    return refuse("overwrite is not enabled: the server was not started with --allow-overwrite.", "Leave overwrite out. The originals stay and the result goes next to them.");
  }
  if (args.overwrite && suffix === "") {
    return refuse("overwrite needs a suffix: without one a result could replace an original.", "Give a suffix, or leave overwrite out.");
  }

  let outputDir: string | undefined;
  if (args.output_dir) {
    const checked = await policy.check(args.output_dir);
    if (!checked.ok) {
      return refuse(`output_dir is not allowed: ${checked.reason}.`, `Use a folder inside an allowed folder: ${policy.describe().map((r) => clean(r)).join(", ")}.`);
    }
    const info = await lstat(checked.real).catch(() => null);
    if (info && !info.isDirectory()) return refuse("output_dir is a file, not a folder. Nothing was sent.", "Give the name of a folder; it is created when it does not exist.");
    outputDir = checked.real;
  }

  if (policy.roots.length === 0) {
    return refuse("No folder is allowed: the client started the server in a folder that is never allowed (a home folder, a drive root or a system folder).", `Tell the user: ${folderAdvice(env.client?.())}`);
  }

  const found = await scan(policy, args.paths, { recursive: args.recursive ?? true, outputSuffix: suffix || undefined, skipOutputs: true, ...(env.options.maxEntries ? { maxEntries: env.options.maxEntries } : {}) });
  base.skipped = found.skipped.slice(0, 20).map((s) => ({ path: clean(s.path), reason: s.reason }));
  base.not_found = found.notFound.slice(0, 20).map((p) => clean(p));
  summary.found = found.candidates.length;
  const partly = found.truncated ? `PARTIAL: only the first ${found.entriesLooked} entries of the folders were looked at, so there may be more pictures; name a subfolder or a glob for the rest. ` : "";
  const finish = (result: RunResult): RunResult => ({ ...result, message: partly + result.message });
  if (found.candidates.length === 0) {
    const outside = found.skipped.some((s) => s.reason.includes("outside the allowed"));
    return finish({
      ...base,
      status: "nothing_to_do",
      is_error: outside || found.notFound.length > 0,
      message: outside
        ? `Nothing was done: a path is outside the allowed folders (${policy.describe().map((r) => clean(r)).join(", ")}).`
        : found.notFound.length > 0
          ? "Nothing was done: a path does not exist."
          : "No pictures were found.",
      next_step: outside ? "Use paths inside the allowed folders, or ask the user to start the server with --allow-dir." : "Check the path with find_images.",
    });
  }

  const originals = new Set(found.candidates.map((c) => fold(c.real)));
  const claimed = new Map<string, string>();
  const toSend: Plan[] = [];
  const skippedLines: FileLine[] = [];
  let smallestAlready = 0;
  const fail = (input: string, code: string, message: string) => {
    summary.failed += 1;
    base.failures.push({ input, code, message });
  };

  for (const candidate of found.candidates) {
    const { dir, stem } = outputBase(candidate, outputDir, suffix);
    const expected = expectedExtension(candidate, operation.params.format);
    const input = displayPath(policy, candidate.real);
    const name = outputName(stem, expected);
    const target = path.join(dir, name);
    const key = fold(target);
    const other = claimed.get(key);
    if (other !== undefined) {
      fail(input, "OUTPUT_NAME_CONFLICT", `not sent: its result would be ${clean(name)}, the same file as the result of ${other}. Rename one of the two, or call again for this one with another suffix.`);
      continue;
    }
    claimed.set(key, input);
    if (Buffer.byteLength(name) > MAX_NAME_BYTES) {
      fail(input, "OUTPUT_NAME_TOO_LONG", "not sent: the name of the result would be too long. Rename the file.");
      continue;
    }
    const checked = await policy.check(target);
    if (!checked.ok) {
      fail(input, "OUTPUT_NOT_ALLOWED", `not sent: ${checked.reason}`);
      continue;
    }
    if (originals.has(key) || originals.has(fold(checked.real))) {
      fail(input, "OUTPUT_IS_AN_ORIGINAL", `not sent: its result would replace ${clean(name)}, a picture of this call. Use a suffix.`);
      continue;
    }
    const keptKey = `${candidate.real}\n${candidate.size}\n${candidate.mtimeMs}\n${JSON.stringify(operation)}`;
    if (!args.overwrite) {
      const done = await existingOutput(dir, stem, expected);
      if (done) {
        summary.skipped_existing += 1;
        skippedLines.push({ input, bytes_before: candidate.size, status: `skipped, output exists: ${displayPath(policy, done)}` });
        continue;
      }
    }
    if (session.kept.has(keptKey)) {
      smallestAlready += 1;
      summary.kept_original += 1;
      skippedLines.push({ input, bytes_before: candidate.size, status: "not sent again, it could not be made smaller before" });
      continue;
    }
    toSend.push({ candidate, input, dir, stem, expected, key, keptKey });
  }

  const skippedText = [
    summary.skipped_existing ? `${summary.skipped_existing} already have an output and are skipped` : "",
    smallestAlready ? `${smallestAlready} could not be made smaller before and are not sent again` : "",
    summary.failed ? `${summary.failed} cannot be done (see the list)` : "",
  ].filter(Boolean);

  if (args.dry_run) {
    summary.bytes_before = toSend.reduce((n, p) => n + p.candidate.size, 0);
    return finish({
      ...base,
      status: "dry_run",
      message: [`Dry run: ${toSend.length} image(s) would be sent (at most ${toSend.length} images charged; a picture the API cannot make smaller is returned as it is and not charged)`, ...skippedText].join(", ") + ".",
      files: [...toSend.map((p) => ({ input: p.input, bytes_before: p.candidate.size })), ...skippedLines],
      next_step: toSend.length > CONFIRM_ABOVE ? `Call again without dry_run and with max_images: ${toSend.length} to confirm.` : "Call again without dry_run to do it.",
    });
  }

  const nothing = (): RunResult =>
    finish({
      ...base,
      status: summary.failed > 0 ? "error" : "nothing_to_do",
      is_error: summary.failed > 0,
      message: `Nothing was sent or charged: ${skippedText.join(", ") || "no picture is left to do"}.`,
      files: skippedLines,
    });
  if (toSend.length === 0) return nothing();

  if (toSend.length > CONFIRM_ABOVE && args.max_images === undefined) {
    return finish({
      ...base,
      status: "needs_confirmation",
      message: `${toSend.length} images would be sent, which is more than ${CONFIRM_ABOVE}. Nothing was sent or charged.`,
      files: skippedLines,
      next_step: `Ask the user. If they agree, call again with max_images: ${toSend.length}. A smaller max_images does the first ones only.`,
    });
  }

  const apiKey = await resolveApiKey(env.env ?? process.env);
  if (!apiKey.key) {
    return refuse(`No API key is set.${keyProblem(env.env ?? process.env)}`, "Tell the user to get a key at https://shrinkee.com/dashboard/api and give it to this server as the SHRINKEE_API_KEY environment variable (see the README of @shrinkee/mcp), or to run `shrinkee login`.");
  }
  const client = env.makeClient
    ? env.makeClient(apiKey.key)
    : new ShrinkeeClient({ apiKey: apiKey.key, userAgent: `shrinkee-mcp/${SERVER_VERSION}`, ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}) });

  // From here to the reservation below nothing may wait: another call reads the same session.
  const free = toSend.filter((p) => !session.busy.has(p.key));
  const busyElsewhere = toSend.length - free.length;
  for (const p of toSend) {
    if (session.busy.has(p.key)) skippedLines.push({ input: p.input, bytes_before: p.candidate.size, status: "not sent, another call is working on it" });
  }
  const wanted = args.max_images === undefined ? free : free.slice(0, args.max_images);
  const queue = wanted.slice(0, Math.max(0, options.maxImagesPerSession - session.sent));
  const sessionCut = wanted.length - queue.length;
  const waiting = free.length - wanted.length;
  if (queue.length === 0) {
    if (sessionCut > 0) {
      return finish({ ...base, status: "stopped", is_error: true, message: `The limit of ${options.maxImagesPerSession} images for this session is reached. Nothing was sent.`, files: skippedLines, next_step: "Tell the user. They can restart the server with a higher --max-images-per-session." });
    }
    return finish({ ...base, status: "nothing_to_do", message: `Nothing was sent: another call is working on ${busyElsewhere} of these image(s).`, files: skippedLines, next_step: "Wait for that call to finish, then call again. Finished files are skipped." });
  }
  session.sent += queue.length;
  for (const p of queue) session.busy.add(p.key);

  // The budget and a cancel stop new images only. A request that is out is paid for, so its result is
  // waited for and saved.
  let timeUp = false;
  const timer = setTimeout(() => (timeUp = true), options.callBudgetSeconds * 1000);
  let fatal: ShrinkeeApiError | undefined;
  let taken = 0;
  let sent = 0;

  const byId = new Map<string, Plan>();
  const inputs = (async function* (): AsyncGenerator<ManyInput> {
    for (const plan of queue) {
      if (timeUp || signal?.aborted || fatal) return;
      taken += 1;
      const id = plan.candidate.real;
      if (!args.overwrite && (await existingOutput(plan.dir, plan.stem, plan.expected))) {
        summary.skipped_existing += 1;
        continue;
      }
      try {
        // A folder that cannot be made is found out before the picture is paid for.
        await mkdir(plan.dir, { recursive: true });
      } catch {
        fail(plan.input, "WRITE_FAILED", "not sent: the folder for the result cannot be created");
        continue;
      }
      let bytes: Uint8Array;
      try {
        ({ bytes } = await readPicture(policy, id, id));
      } catch (error) {
        const problem = error instanceof FileProblem ? error : new FileProblem("FILE_UNREADABLE", "cannot read the file");
        fail(plan.input, problem.code, problem.message);
        continue;
      }
      byId.set(id, plan);
      sent += 1;
      yield { id, file: bytes };
    }
  })();

  const clean_params = Object.fromEntries(Object.entries(operation.params).filter(([, v]) => v !== undefined));
  const many = client.processMany(
    inputs,
    operation.kind === "optimize" ? { operation: "optimize", params: clean_params } : { operation: "resize", params: clean_params },
    { concurrency: options.concurrency },
  );

  let done = 0;
  const written: FileLine[] = [];
  try {
    for await (const item of many as AsyncIterable<ManyResult>) {
      const plan = byId.get(item.id);
      if (!plan) continue;
      const { input, candidate } = plan;
      done += 1;
      if (item.ok) {
        const result = item.result;
        if (!result.originalKept) summary.images_charged += 1;
        // A kept original of a resize is still written: whoever asked for a folder of resized
        // pictures gets every one of them.
        if (result.originalKept && operation.kind === "optimize") {
          session.kept.add(plan.keptKey);
          summary.processed += 1;
          summary.kept_original += 1;
          summary.bytes_before += candidate.size;
          summary.bytes_after += candidate.size;
          written.push({ input, bytes_before: candidate.size, bytes_after: candidate.size, saved_percent: 0, kept_original: true });
        } else {
          const got = OUTPUT_EXTENSION[result.contentType.split(";")[0]!.trim()] ?? ".img";
          const target = path.join(plan.dir, outputName(plan.stem, plan.expected, got));
          const lost = result.originalKept ? "it was not charged, and the result was not saved" : "the picture was charged but the result was not saved";
          try {
            const checked = await policy.check(target);
            if (!checked.ok) throw new FileProblem("OUTPUT_NOT_ALLOWED", checked.reason);
            await mkdir(path.dirname(checked.real), { recursive: true });
            // The folder may have been swapped for a link since the first check: look once more, right before writing.
            const again = await policy.check(checked.real);
            if (!again.ok || again.real.toLowerCase() !== checked.real.toLowerCase()) throw new FileProblem("OUTPUT_NOT_ALLOWED", "the output folder changed");
            await writeOutput(checked.real, result.bytes, args.overwrite === true);
            summary.processed += 1;
            if (result.originalKept) summary.kept_original += 1;
            summary.bytes_before += candidate.size;
            summary.bytes_after += result.bytes.length;
            written.push({ input, output: displayPath(policy, checked.real), bytes_before: candidate.size, bytes_after: result.bytes.length, saved_percent: percent(candidate.size, result.bytes.length), ...(result.originalKept ? { kept_original: true } : {}) });
          } catch (error) {
            const code = error instanceof FileProblem ? error.code : "WRITE_FAILED";
            const why = code === "OUTPUT_EXISTS" ? "an output appeared meanwhile and was not replaced" : code === "OUTPUT_NOT_ALLOWED" ? (error as FileProblem).message : "the result could not be written";
            fail(input, code, `${why}; ${lost}`);
          }
        }
      } else {
        const error = item.error;
        if (error.code === "ABORTED_AFTER_FATAL") {
          sent -= 1;
          continue;
        }
        fail(input, clean(error.code, 60), clean(error.message, 200));
        if (error.status === 401 || error.status === 402 || error.status === 403 || error.code === "DAILY_CAP_REACHED" || error.code === "API_FREE_IP_LIMIT_REACHED" || error.code === "API_FREE_DAILY_LIMIT_REACHED") fatal ??= error;
      }
      progress(done, queue.length, `${done} of ${queue.length}`);
    }
  } finally {
    clearTimeout(timer);
    session.sent -= queue.length - sent;
    for (const p of queue) session.busy.delete(p.key);
  }

  summary.saved_percent = percent(summary.bytes_before, summary.bytes_after);
  base.files = [...written, ...skippedLines];
  if (outputDir) base.output_dir = displayPath(policy, outputDir);

  const parts = [`${summary.processed} of ${queue.length} image(s) done`, `${summary.images_charged} charged`, summary.kept_original ? `${summary.kept_original} kept as they were (not charged)` : "", summary.skipped_existing ? `${summary.skipped_existing} skipped (output exists)` : "", busyElsewhere ? `${busyElsewhere} left to another call that is working on them` : "", summary.failed ? `${summary.failed} failed` : "", `${summary.bytes_before} -> ${summary.bytes_after} bytes (${summary.saved_percent}% saved)`].filter(Boolean);
  if (fatal) {
    return finish({ ...base, status: "stopped", is_error: true, message: `Stopped: ${clean(fatal.message)}. ${parts.join(", ")}.`, next_step: adviceFor(fatal) });
  }
  const unfinished = queue.length - taken;
  const cancelled = signal?.aborted === true;
  const nothingSaved = summary.failed > 0 && summary.processed === 0;
  const incomplete = unfinished + sessionCut + waiting + busyElsewhere > 0 || cancelled || summary.failed > 0;
  const result: RunResult = { ...base, status: nothingSaved ? "error" : incomplete ? "partial" : "done", is_error: nothingSaved, message: parts.join(", ") + "." };
  if (cancelled) result.message += " The call was canceled; finished files are kept.";
  else if (unfinished > 0) {
    result.next_step = `The time budget of ${options.callBudgetSeconds} seconds for one call ended with ${unfinished} image(s) left. Call again with the same arguments: finished files are skipped and not charged twice.`;
  }
  if (sessionCut > 0) result.next_step = `${sessionCut} image(s) were not sent because the session limit of ${options.maxImagesPerSession} images is reached. Tell the user.`;
  else if (waiting > 0) result.next_step = `${waiting} more image(s) are waiting. Ask the user, then call again with max_images: ${waiting} or more.`;
  return finish(result);
}
