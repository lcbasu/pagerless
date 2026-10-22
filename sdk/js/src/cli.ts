/** The `pagerless` command (bin/pagerless.mjs). Node only; never imported by the SDK entries. */
import { main } from "./cli/main.js";

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    // Only the message: a stack could include file contents, and keys are never in messages we build.
    process.stderr.write(`pagerless: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
