/**
 * What a user of a given client has to do so that the server may work in their project. The client names itself
 * when it connects; the text is only a hint for the answer, never a permission.
 */

/** A `${...}` that reaches the server as it is: the client did not know the variable and did not replace it. */
export function isUnreplaced(value: string): boolean {
  return /\$\{[^}]*\}/.test(value);
}

const ADVICE: Array<[RegExp, string]> = [
  // The app has a new name since 30 November 2026; both are recognized.
  [/cursor|grok[ _-]?build/i, 'In Grok Build (formerly Cursor), add "--allow-dir", "${workspaceFolder}" to the args of the shrinkee server in mcp.json, open a folder, and restart the app.'],
  [/claude[ -]?code/i, "In Claude Code, start it in your project folder, or add the server again with --allow-dir: claude mcp add --scope user shrinkee -- npx -y @shrinkee/mcp --allow-dir /path/to/your/project"],
  [/claude/i, 'In Claude Desktop, add "--allow-dir", "/path/to/your/images" to the args of the shrinkee server in claude_desktop_config.json, and restart Claude Desktop.'],
  [/visual studio code|vscode/i, 'In VS Code, add "--allow-dir", "${workspaceFolder}" to the args of the shrinkee server in .mcp.json, open a folder, and restart the server.'],
  [/codex/i, 'In Codex, add "--allow-dir", "/path/to/your/project" to the args of the shrinkee server in config.toml, and restart Codex.'],
  [/gemini/i, 'In Gemini CLI, add "--allow-dir", "/path/to/your/project" to the args of the shrinkee server in settings.json, and restart Gemini CLI.'],
];

export function folderAdvice(client: string | undefined): string {
  return ADVICE.find(([name]) => name.test(client ?? ""))?.[1] ?? "Add --allow-dir <folder> to the server's arguments and restart the client.";
}
