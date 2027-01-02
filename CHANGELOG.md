# Changelog

## 0.1.2 — 2027-01-02

- 100 images a month are free without a card: the answers, the skill and the README say so
- The advice after a refusal tells apart: the free images of the month are used up, no card, no API billing, an e-mail address that is not confirmed
- The plugin for Claude Code has no variable in its command: the server reads your project folder from `CLAUDE_PROJECT_DIR`
- Grok Build (formerly Cursor) is named as it is called now

## 0.1.1 — 2027-01-01

- The plugins and the extension for Cursor, Claude Code and Gemini CLI allow your project folder by themselves. In Cursor, 0.1.0 refused every job that reads or writes files
- The plugins for Cursor and Claude Code have a skill that tells the assistant when to use the tools, when an SDK in your app, and when your own image library is enough
- A server that a client starts outside the project resolves relative paths in the first folder named with `--allow-dir`
- A `${...}` that the client did not replace, in a folder or in the key, is reported as that instead of being used
- The answer "no folder is allowed" says what to add in the client that is connected
- The server and its tools carry the Shrinkee icon, for clients that show one
- The contact in the manifests is info@shrinkee.com

## 0.1.0 — 2027-01-01, first public release

- Four tools: `find_images`, `optimize_images`, `resize_images` and `check_account`
- Optimizes, resizes and converts the pictures of a folder: WebP, AVIF, JPEG, PNG and JPEG XL, and HEIC, TIFF and GIF as input
- Works only in the folder the client started it in and in the folders named with `--allow-dir`; originals are never changed
- A picture whose result exists is skipped, two pictures with one result name are not both sent, and the answer says how many images were charged
- More than 50 pictures need a confirmation, and a run has a limit of its own (`--max-images-per-session`)
- `dry_run` shows the plan without sending anything
- A long job reports progress and stops starting new pictures after 45 seconds; calling again goes on where it ended
- `find_images` looks at a folder for at most 20 seconds and says when the answer is partial
- Works with clients of the 2026-07-28 revision of the protocol and of the older revisions
