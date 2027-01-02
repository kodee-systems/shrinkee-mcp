<p align="center">
  <img src="https://shrinkee.com/brand/readme-header-1280x320.png" alt="Shrinkee" width="640">
</p>

# Shrinkee for AI assistants (MCP)

One API for the images in your product. With this server your assistant optimizes, converts and resizes the images of a project: it runs on your computer, reads and writes your files, and uses the Shrinkee API with your key. Node 20+.

Shrinkee is developed by [Kodee](https://www.kodeedev.com).

## What you can say

- "Optimize all images in `public/` to WebP, at most 1600 px wide."
- "Make thumbnails 400 px wide of everything in `assets/` and put them in a folder called `thumbs`."
- "Convert the HEIC photos in `photos/` to JPEG."
- "How much would it cost to optimize this folder?" (nothing is sent and nothing is charged for this)
- "Which images in this project are the biggest?"

The assistant says what it saved and how many images it was charged.

## Install

1. [Get an API key](https://shrinkee.com/dashboard/api). 100 images a month free, no card. After that from 5 USD a month, 2.95 USD per 1,000 images.
2. Give the key to the server as the environment variable `SHRINKEE_API_KEY` (see below), or log in once with the [Shrinkee CLI](https://www.npmjs.com/package/@shrinkee/sdk), `shrinkee login`, and the server uses that login.
3. Add the server to your client. **Never write the key into a file that you commit.**

The server starts with `npx -y @shrinkee/mcp`. It may read and write the folder in which your client started it, the project that Claude Code names in `CLAUDE_PROJECT_DIR`, and the folders you name with `--allow-dir`.

**Set `SHRINKEE_API_KEY` once**, for the clients that take the key from your environment (Claude Desktop keeps it in its own file):

- Windows: press Start, type "environment variables", open "Edit environment variables for your account", click New, and enter the name `SHRINKEE_API_KEY` and your key.
- macOS: open `~/.zshrc` in a text editor (`open -e ~/.zshrc`), add the line `export SHRINKEE_API_KEY=your-key` and save. Then start the client from a new terminal (`claude`, `codex`, `cursor .`, `code .`): an app opened from the Dock does not read this file.

Then restart the client, and on Windows also the terminal you start it from. A key typed into a command (`setx`, `claude mcp add --env`, `shrinkee login --token`) stays in your shell history.

### Claude Code

```bash
claude mcp add --scope user shrinkee -- npx -y @shrinkee/mcp
```

It works in the folder you start Claude Code in. With the key in your environment that is all; you can also pass the key with the command (it is then stored in your user settings, which are not part of any project, and in your shell history):

```bash
claude mcp add --scope user shrinkee --env SHRINKEE_API_KEY=your-key -- npx -y @shrinkee/mcp
```

Or use the plugin: `/plugin marketplace add kodee-systems/shrinkee-mcp` and `/plugin install shrinkee@shrinkee`; it asks for the key, keeps it in Claude Code's credential store and allows your project folder.

### Claude Desktop

Open Settings, Developer, Edit Config. The file is in your user folder, not in a project:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`, or with the installer from the Microsoft package (MSIX) `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

The MSIX build reads the file under `Packages`, and "Edit Config" can open the other one ([reported here](https://github.com/anthropics/claude-code/issues/26073)): if the server doesn't appear after a restart, edit the file under `Packages`.

Add to it:

```json
{
  "mcpServers": {
    "shrinkee": {
      "command": "npx",
      "args": ["-y", "@shrinkee/mcp", "--allow-dir", "/path/to/your/images"],
      "env": { "SHRINKEE_API_KEY": "your key" }
    }
  }
}
```

If Windows cannot start `npx`, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "@shrinkee/mcp", ...]`. Claude Desktop starts the server in its own folder, not in yours, so name the folder of your pictures with `--allow-dir`.

### Grok Build desktop app

The app was called Cursor until 30 November 2026; its files keep the name `.cursor`.

`.cursor/mcp.json` in the project (or `~/.cursor/mcp.json` for all projects; on Windows `%USERPROFILE%\.cursor\mcp.json`). The key comes from your environment. `--allow-dir` is needed, because the app starts the server outside your project. If a tool still answers that no folder is allowed, put the block into `.cursor/mcp.json` in the project.

```json
{
  "mcpServers": {
    "shrinkee": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@shrinkee/mcp", "--allow-dir", "${workspaceFolder}"],
      "env": { "SHRINKEE_API_KEY": "${env:SHRINKEE_API_KEY}" }
    }
  }
}
```

### VS Code

`.mcp.json` in the root of the workspace. The key comes from your environment:

```json
{
  "mcpServers": {
    "shrinkee": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@shrinkee/mcp", "--allow-dir", "${workspaceFolder}"],
      "env": { "SHRINKEE_API_KEY": "${SHRINKEE_API_KEY}" }
    }
  }
}
```

The older `.vscode/mcp.json`, which VS Code is replacing, can ask for the key once without storing it in the file:

```json
{
  "inputs": [{ "type": "promptString", "id": "shrinkee-key", "description": "Shrinkee API key", "password": true }],
  "servers": {
    "shrinkee": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@shrinkee/mcp", "--allow-dir", "${workspaceFolder}"],
      "env": { "SHRINKEE_API_KEY": "${input:shrinkee-key}" }
    }
  }
}
```

### Codex

In `~/.codex/config.toml`. `env_vars` passes your key from the environment you start Codex in to the server:

```toml
[mcp_servers.shrinkee]
command = "npx"
args = ["-y", "@shrinkee/mcp"]
env_vars = ["SHRINKEE_API_KEY"]
```

If a tool answers that your project is outside the allowed folders, add `"--allow-dir", "/path/to/your/project"` to `args`.

### Gemini CLI

Install the extension with `gemini extensions install https://github.com/kodee-systems/shrinkee-mcp`; it passes your project folder to the server.

> Claude Code and the Grok Build desktop app (formerly Cursor) have been run. Claude Desktop, VS Code and Codex have not: their blocks follow the documentation of each vendor. The server itself is tested with the official MCP client library in both protocol versions. If a client's block differs, the three facts that matter are the command (`npx -y @shrinkee/mcp`), the environment variable and the allowed folders.

## The guide for the assistant

The plugins for Grok Build (formerly Cursor) and Claude Code also bring a short skill ([skills/shrinkee-images](skills/shrinkee-images/SKILL.md)). It tells the assistant when to use these tools, when to add a Shrinkee SDK to your app for the pictures your users upload, and when the image library you already have is enough.

## The tools

| Tool | Does | Costs |
| --- | --- | --- |
| `find_images` | Lists the pictures in a folder: how many, formats, sizes, the largest. It looks for at most 20 seconds and reports progress; a huge folder gives a partial answer that says so and how to narrow it | nothing, nothing is sent |
| `optimize_images` | Makes pictures smaller, optionally converts them (`format`) or limits their size (`max_width`, `max_height`) | 1 image per picture sent |
| `resize_images` | Resizes to a width and/or height (`width`, `height`, `resize_mode`) | 1 image per picture sent; not charged when nothing changes |
| `check_account` | Checks that the key works and names the workspace | nothing |

Both writing tools take `dry_run` (the plan, free), `output_dir`, `suffix`, `recursive`, `max_images` and `report_file`. When the format and the size stay the same and a picture cannot be made smaller, it is not charged; `optimize_images` writes nothing for it, `resize_images` writes the original under the new name.

## Safety, in plain words

The assistant chooses the arguments, and it can be misled by text in a web page, a file or a file name. So:

- **Only your folders.** The folder where the client started the server, the project in `CLAUDE_PROJECT_DIR`, plus `--allow-dir` folders. Links and junctions are resolved before the check, and a path that leads out is refused. Your home folder, a drive root and system folders are never allowed, also if you name them.
- **Originals are never overwritten or deleted.** The result is written next to the original (`photo.min.webp`) or in `output_dir`, which keeps the subfolders of a folder you named. The file this call would write is skipped when it already exists, and is not charged again. Two pictures that would get the same name (`a.jpg` and `a.png` converted to WebP) are not both sent: the second is reported as `OUTPUT_NAME_CONFLICT`. If the API has to answer in another format than you asked for, the file says both (`photo.min.avif.png`). Replacing outputs needs `overwrite: true` in the call **and** `--allow-overwrite` when the server starts.
- **Cost guard.** More than 50 images in one call are not sent: the answer says how many there are, and the assistant has to ask you and confirm with `max_images`. `--max-images-per-session` (500 by default) is a hard limit.
- Only real pictures, judged by their content, not by the extension. Hidden folders, `node_modules` and `.git` are skipped unless you name them.
- No tool takes a URL, a key or an API address. The key never appears in an answer, an error or a log. No telemetry.
- A file name is data: control characters are removed and the length is limited before it is shown to the assistant.

## Options

| Option | Meaning |
| --- | --- |
| `--allow-dir <folder>` | Another folder the tools may use. Repeat it. |
| `--allow-overwrite` | Lets a call with `overwrite: true` replace an output. |
| `--max-images-per-session <n>` | Hard limit of images sent in one run. Default 500. |
| `--concurrency <1-16>` | Images in flight. Default 4. |
| `--call-budget-seconds <n>` | A call stops starting new images after this long and says how to go on (finished files are skipped). Pictures already sent are still waited for and saved. Default 45. |
| `--base-url <url>` | Another API address, for testing. |

## Troubleshooting

- **"No API key is set."** Set `SHRINKEE_API_KEY` in the client's server settings (see above) or run `shrinkee login`.
- **The free images of the month are used up (402).** The answer says when they start again. To go on now, turn on API billing in the [dashboard](https://shrinkee.com/dashboard/api).
- **"The key's workspace has no API billing" (402).** Turn it on in the [dashboard](https://shrinkee.com/dashboard/api).
- **The e-mail address is not confirmed (403).** Confirm it; the [dashboard](https://shrinkee.com/dashboard/api) sends the mail again.
- **"outside the allowed folders".** The client started the server in another folder. Add `--allow-dir <folder>`.
- **"No folder is allowed."** The client started the server in your home folder, a drive root or a system folder. Add `--allow-dir <your project folder>`.
- **A long job ends with "Call again with the same arguments".** The server stops starting new images after the call budget, and after a cancel. Ask the assistant to continue; finished files are skipped and not charged twice.
- Messages go to stderr; most clients show them in the server's log.

## Pricing

100 images a month free, no card. After that from 5 USD a month, 2.95 USD per 1,000 images. Prices are graduated, and a payment card is needed only for API billing. Details on [shrinkee.com/pricing](https://shrinkee.com/pricing). Your data: [privacy](https://shrinkee.com/privacy) and [terms](https://shrinkee.com/terms).

## Links

[Documentation](https://shrinkee.com/docs/integrations/mcp) · [JavaScript SDK](https://www.npmjs.com/package/@shrinkee/sdk) · [API reference](https://shrinkee.com/docs/api) · [Pricing](https://shrinkee.com/pricing) · [Security](SECURITY.md) · [Support](mailto:info@shrinkee.com)

## License

Copyright (c) 2026 Kodee s. r. o. MIT licence, see [LICENSE](LICENSE).
