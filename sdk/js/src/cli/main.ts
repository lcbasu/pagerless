import { hostname } from "node:os";
import { basename, resolve } from "node:path";
import { SDK_VERSION } from "../version.js";
import { connect, parseArgs, USAGE } from "./connect.js";
import { nodeFiles, nodeRunner, nodeTerm } from "./io.js";
import { diskRepo } from "./repo.js";
import { handOver, isNewer, latestVersion, NO_UPDATE } from "./update.js";

/** `npx pagerless …`. Exits with connect's code; unexpected errors print one line, never a key. */
export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, process.env);
  if ("error" in parsed) {
    process.stderr.write(`${parsed.error}\n`);
    return 1;
  }
  if (parsed.command !== "connect") {
    process.stdout.write(parsed.command === "help" ? USAGE : `${SDK_VERSION}\n`);
    return 0;
  }
  // A repo's own node_modules copy (connect installs one) would otherwise pin it to an old connect.
  if (!process.env[NO_UPDATE]) {
    const latest = await latestVersion((input, init) => fetch(input, init));
    if (latest && isNewer(latest, SDK_VERSION)) {
      process.stdout.write(`Using the newest connect, ${latest} (this copy is ${SDK_VERSION}).\n`);
      const code = await handOver(latest, argv);
      if (code !== -1) return code;
      process.stdout.write(`Couldn't start ${latest}, carrying on with ${SDK_VERSION}.\n`);
    }
  }
  const root = resolve(process.cwd());
  return connect(parsed.args, {
    root,
    repoName: basename(root),
    repo: diskRepo(root),
    files: nodeFiles(root),
    term: nodeTerm(),
    run: nodeRunner,
    fetch: (input, init) => fetch(input, init),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    hostname: hostname(),
  });
}
