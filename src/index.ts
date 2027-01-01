import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { HELP, OptionError, parseArgs } from "./options.js";
import { buildServer, makeEnv, SERVER_VERSION } from "./server.js";

async function main(): Promise<void> {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof OptionError) {
      process.stderr.write(`shrinkee-mcp: ${error.message}\n\n${HELP}`);
      process.exit(2);
    }
    throw error;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }
  // The folders are resolved once; every connection gets its own server.
  const { env, notes } = await makeEnv(options);
  for (const note of notes) process.stderr.write(`shrinkee-mcp: ${note}\n`);
  process.stderr.write(`shrinkee-mcp ${SERVER_VERSION}: allowed folders: ${env.policy.describe().join(", ") || "none"}\n`);
  void serveStdio(() => buildServer(env), { onerror: (error) => process.stderr.write(`shrinkee-mcp: ${error.message}\n`) });
}

main().catch((error: unknown) => {
  process.stderr.write(`shrinkee-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
