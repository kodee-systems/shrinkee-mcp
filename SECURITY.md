# Security

Report a vulnerability to security@shrinkee.com.

Include a description, the package version, and a way to reproduce the issue. Do not open a public issue for a security report.

## What this server protects

The assistant chooses the arguments of every tool call, and it can be misled by text in a web page, a file or a file name. So:

- It reads and writes only inside the folder where the client started it, the project named in `CLAUDE_PROJECT_DIR` and the folders given with `--allow-dir`. Paths are resolved first (links, junctions, short names), and a home folder, a drive root or a system folder is never allowed.
- It never overwrites or deletes an original. Replacing an output needs `overwrite: true` in the call and `--allow-overwrite` at the start.
- More than 50 images in one call are not sent without a number the user agreed to, and `--max-images-per-session` (500 by default) is a hard limit.
- No tool takes a URL, a key or an API address. The key is read from `SHRINKEE_API_KEY` or the Shrinkee CLI login, and it never appears in an answer, an error or a log.
