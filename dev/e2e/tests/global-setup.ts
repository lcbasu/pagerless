import { checkStack, formatMissing, PIECES } from "../src/stack.js";

/** Stops the run at once, naming every piece of `make dev` that is not answering. */
export default async function setup(): Promise<void> {
  const missing = await checkStack(PIECES);
  if (missing.length > 0) throw new Error(formatMissing(missing));
}
