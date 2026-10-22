import type { Unit } from "../detect.js";
import type { Command } from "../plan.js";
import type { Repo } from "../repo.js";

/**
 * Apps that run on people's devices: iOS/macOS (Swift), Android (Kotlin/Java), Flutter, browser
 * extensions. Each language is one file in this folder, registered with one line in index.ts.
 * Their keys are client keys (pl_pub_…): publishable, so they go in the app's own code.
 */
export type DeviceRuntime = "swift" | "android" | "flutter" | "extension";

/** What a language's codemod gives back for one unit: whole-file edits and by-hand steps. */
export type LangChange = {
  edits: Array<{ path: string; before: string | null; after: string; why: string }>;
  manual: string[];
};

export interface Lang {
  runtime: DeviceRuntime;
  /**
   * False while the language's SDK isn't published: connect then lists the app but edits nothing, since
   * a dependency that doesn't resolve breaks the build (proofsource's Android app, 0.2.1).
   */
  available: boolean;
  /** The "runs on" word: "Swift", "Android". */
  label: string;
  /** Every app of this kind in the repo. Pure over the repo. */
  detect(repo: Repo): Unit[];
  /** Insert-only edits for one of its units; a by-hand step instead of any edit it can't make for sure. */
  change(repo: Repo, unit: Unit): LangChange;
  /** A command that fetches the new dependency, when the language has one ("flutter pub get"). */
  install?(unit: Unit): Command | null;
}

/**
 * Stands in for the client key in the diff connect shows. On apply, connect mints a client key for the
 * app and puts it here, so the plan never shows a key and a rerun finds the real one.
 */
export const CLIENT_KEY_SLOT: string = "pl_pub_set_by_pagerless_connect";

/** A real client key in a file: the app already has its key. */
export const CLIENT_KEY_RE: RegExp = /\bpl_pub_[0-9a-f]{32}\b/;
