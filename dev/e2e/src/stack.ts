import { urls } from "./config.js";

/**
 * The local stack `make dev` starts. `checkStack` asks each piece one cheap question and returns
 * the ones that did not answer, so the e2e run can stop at once with "start X" instead of failing
 * three steps later with a confusing timeout.
 */

export type Piece = {
  name: string;
  port: number;
  /** Any HTTP answer (even 404) from this URL means the piece is up. */
  url: string;
  /** How to bring it up. */
  hint: string;
};

const port = (u: string) => Number(new URL(u).port);

const piece = (p: Omit<Piece, "port">): Piece => ({ ...p, port: port(p.url) });

export const PIECES: readonly Piece[] = [
  { name: "api (cloud/api + ingest/core/deliver)", url: `${urls.api}/health`, hint: "make dev" },
  { name: "sample-shop", url: `${urls.shop}/health`, hint: "make dev" },
  { name: "fake-host", url: `${urls.fakeHost}/health`, hint: "make dev" },
  { name: "fake-twilio", url: `${urls.fakeTwilio}/health`, hint: "make dev" },
  { name: "push-bridge", url: `${urls.pushBridge}/health`, hint: "make dev" },
  { name: "web", url: `${urls.web}/`, hint: "make dev" },
  { name: "Mailpit", url: `${urls.mailpit}/api/v1/info`, hint: "./scripts/dev-mailpit.sh (make dev runs it)" },
  { name: "watchdog", url: `${urls.watchdog}/healthz`, hint: "make dev" },
].map(piece);

export type Missing = { piece: Piece; error: string };

export async function checkStack(
  pieces: readonly Piece[],
  doFetch: typeof fetch = fetch,
  timeoutMs = 3000,
): Promise<Missing[]> {
  const results = await Promise.all(
    pieces.map(async (piece): Promise<Missing | null> => {
      try {
        const res = await doFetch(piece.url, { signal: AbortSignal.timeout(timeoutMs) });
        await res.arrayBuffer();
        return null;
      } catch (e) {
        return { piece, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  return results.filter((m): m is Missing => m !== null);
}

export function formatMissing(missing: Missing[]): string {
  const lines = missing.map((m) => `  - ${m.piece.name} on :${m.piece.port} (${m.piece.url}): ${m.error}`);
  const hints = [...new Set(missing.map((m) => m.piece.hint))].join(" / ");
  return `The local stack is not fully up. Not answering:\n${lines.join("\n")}\nStart it with: ${hints}`;
}
