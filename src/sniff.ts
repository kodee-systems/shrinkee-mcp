/** What a file is, from its first bytes. The extension is never trusted. */
export type ImageKind = "jpeg" | "png" | "webp" | "avif" | "heic" | "jxl" | "tiff" | "gif";

export type Sniffed = { kind: ImageKind; mime: string; width?: number; height?: number };

const HEIC_BRANDS = new Set(["heic", "heix", "heiv", "hevc", "hevx", "heif", "mif1", "msf1", "heim", "heis", "hevm", "hevs"]);

const MIME: Record<ImageKind, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  jxl: "image/jxl",
  tiff: "image/tiff",
  gif: "image/gif",
};

function ascii(bytes: Uint8Array, from: number, to: number): string {
  let out = "";
  for (let i = from; i < to && i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

/** The kind of picture, or null when the bytes are not one of the formats the API takes. */
export function sniffKind(bytes: Uint8Array): ImageKind | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === "PNG" && bytes[4] === 0x0d && bytes[5] === 0x0a) return "png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  if (ascii(bytes, 0, 4) === "GIF8") return "gif";
  if (bytes[0] === 0xff && bytes[1] === 0x0a) return "jxl";
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0x0c && ascii(bytes, 4, 8) === "JXL ") return "jxl";
  if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a)) return "tiff";
  if (ascii(bytes, 4, 8) === "ftyp") {
    const major = ascii(bytes, 8, 12);
    if (major === "avif" || major === "avis") return "avif";
    const head = ascii(bytes, 8, Math.min(bytes.length, 64));
    if (HEIC_BRANDS.has(major)) return head.includes("avif") ? "avif" : "heic";
    if (head.includes("avif")) return "avif";
  }
  return null;
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = bytes[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
  }
  return null;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  const chunk = ascii(bytes, 12, 16);
  if (chunk === "VP8X" && bytes.length >= 30) {
    return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) };
  }
  if (chunk === "VP8 " && bytes.length >= 30) {
    return { width: (bytes[26]! | (bytes[27]! << 8)) & 0x3fff, height: (bytes[28]! | (bytes[29]! << 8)) & 0x3fff };
  }
  if (chunk === "VP8L" && bytes.length >= 25) {
    const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Kind, MIME type and, where the header says so cheaply, the size in pixels. */
export function sniffImage(bytes: Uint8Array): Sniffed | null {
  const kind = sniffKind(bytes);
  if (!kind) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: { width: number; height: number } | null = null;
  if (kind === "png" && bytes.length >= 24) size = { width: view.getUint32(16), height: view.getUint32(20) };
  else if (kind === "gif" && bytes.length >= 10) size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  else if (kind === "jpeg") size = jpegSize(bytes);
  else if (kind === "webp") size = webpSize(bytes);
  return { kind, mime: MIME[kind], ...(size && size.width > 0 && size.height > 0 ? size : {}) };
}

export const OUTPUT_EXTENSION: Record<string, string> = {
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/jxl": ".jxl",
};
