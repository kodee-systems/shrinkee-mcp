import { constants } from "node:fs";
import { link, lstat, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { PathPolicy } from "./paths.js";
import { MAX_FILE_BYTES } from "./scan.js";
import { sniffImage, type Sniffed } from "./sniff.js";

export class FileProblem extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Reads a picture once. The bytes that are checked (size, kind) are the bytes that are sent: nothing is read
 * a second time. The path is resolved again afterwards, and the file that was read must still be the one
 * at that path, so a swap between the check and the read is caught.
 */
export async function readPicture(policy: PathPolicy, display: string, real: string): Promise<{ bytes: Uint8Array; sniffed: Sniffed }> {
  const nofollow = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
  let handle;
  try {
    handle = await open(real, constants.O_RDONLY | nofollow);
  } catch (error) {
    throw new FileProblem("FILE_UNREADABLE", `cannot open the file (${(error as NodeJS.ErrnoException).code ?? "error"})`);
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw new FileProblem("NOT_A_FILE", "not a regular file");
    if (opened.size === 0n) throw new FileProblem("EMPTY_FILE", "the file is empty");
    if (opened.size > BigInt(MAX_FILE_BYTES)) throw new FileProblem("FILE_TOO_LARGE", "the file is larger than 50 MiB");
    const bytes = new Uint8Array(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== bytes.length) throw new FileProblem("CHANGED_WHILE_READING", "the file changed while it was read");
    const again = await policy.check(display);
    if (!again.ok || again.real.toLowerCase() !== real.toLowerCase()) {
      throw new FileProblem("CHANGED_WHILE_READING", "the path now leads somewhere else");
    }
    const now = await stat(real, { bigint: true });
    if (now.ino !== opened.ino || now.dev !== opened.dev || now.size !== opened.size) {
      throw new FileProblem("CHANGED_WHILE_READING", "the file was replaced while it was read");
    }
    const sniffed = sniffImage(bytes);
    if (!sniffed) throw new FileProblem("NOT_A_PICTURE", "the content is not a picture the API takes");
    return { bytes, sniffed };
  } finally {
    await handle.close();
  }
}

export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes through a temp file in the same folder. Without `overwrite` the final step is a hard link, which fails
 * when the target exists, so a file that appeared meanwhile is never replaced.
 */
export async function writeOutput(target: string, data: Uint8Array, overwrite: boolean): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.${randomBytes(8).toString("hex")}.shrinkee-part`);
  const handle = await open(temp, "wx", 0o644);
  try {
    await handle.writeFile(data);
    await handle.sync().catch(() => undefined);
  } catch (error) {
    await handle.close();
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    if (overwrite) {
      await rename(temp, target);
      return;
    }
    try {
      await link(temp, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new FileProblem("OUTPUT_EXISTS", "the output file exists");
      // No hard links here (some file systems): fall back to a check and a rename.
      if (await exists(target)) throw new FileProblem("OUTPUT_EXISTS", "the output file exists");
      await rename(temp, target);
      return;
    }
    await unlink(temp);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}
