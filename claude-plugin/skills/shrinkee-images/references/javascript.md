# JavaScript or TypeScript on Node.js (Express, Next.js, ...)

## Install

```bash
npm install @shrinkee/sdk
```

The example uses Express and Multer. In another framework keep the same steps on the server: for example in a Next.js route handler, `client.optimize({ file: Buffer.from(await file.arrayBuffer()), format: "webp" })`.

## An upload handler

First: `npm install express multer`

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```js
import express from "express";
import multer from "multer";
import { ShrinkeeClient } from "@shrinkee/sdk";

const client = new ShrinkeeClient({ apiKey: process.env.SHRINKEE_API_KEY });
const app = express();

const upload = multer({ limits: { fileSize: 50 * 1024 * 1024 } });

app.post("/upload", upload.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Send an image in the field 'image'" });

  try {
    const result = await client.optimize({ file: req.file.buffer, format: "webp" });
    res.type(result.contentType).send(Buffer.from(result.bytes));
  } catch (error) {
    console.error(error);
    const badImage = error.status === 413 || error.status === 422;
    res.status(badImage ? error.status : 502).json({ error: "The image could not be processed" });
  }
});

// Multer rejects a file over the limit before the handler runs.
app.use((error, req, res, next) => {
  if (error.code !== "LIMIT_FILE_SIZE") return next(error);
  res.status(413).json({ error: "The image is larger than 50 MiB" });
});

app.listen(3000);
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```js
const result = await client.resize({ file: "photo.jpg", width: 400, height: 400, format: "webp" });
await writeFile("thumb.webp", result.bytes);
```

## When nothing can be gained

The original comes back and is not charged:

```js
const result = await client.optimize({ file: "logo.png" });
if (result.originalKept) {
  console.log("Already as small as it gets, not billed");
} else {
  await writeFile("logo.png", result.bytes);
}
```

## Errors

```js
import { ShrinkeeApiError, ShrinkeeClient } from "@shrinkee/sdk";

const client = new ShrinkeeClient({ apiKey: process.env.SHRINKEE_API_KEY });

try {
  await client.optimize({ file: "photo.jpg", format: "webp" });
} catch (error) {
  if (!(error instanceof ShrinkeeApiError)) throw error;

  if (error.status === 402) {
    console.error("Check the API plan and the card: https://shrinkee.com/dashboard/billing");
  } else {
    console.error(`${error.status} ${error.code}: ${error.message} (request ${error.requestId})`);
  }
}
```
