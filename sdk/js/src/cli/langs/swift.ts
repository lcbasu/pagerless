import type { Unit } from "../detect.js";
import type { Repo } from "../repo.js";
import { baseName, dirOf, filesUnder } from "../repo.js";
import { firstMatch, indentOf, innerIndent, insertAfter, insideCrossPlatformApp, lastMatch, lines } from "./text.js";
import { CLIENT_KEY_SLOT, type Lang, type LangChange } from "./types.js";

/** Swift apps (iOS, iPadOS, macOS, watchOS, tvOS, visionOS): an Xcode project and its @main entry. */

export const SWIFT_PACKAGE_URL = "https://github.com/lcbasu/pagerless-swift";

const START = `Pagerless.start(key: "${CLIENT_KEY_SLOT}")`;

/** Which kind of @main entry a Swift file is, or null. */
export function swiftEntryKind(text: string): "swiftui" | "uikit" | "appkit" | null {
  if (!/@main\b|@UIApplicationMain|@NSApplicationMain/.test(text)) return null;
  if (/\bstruct\s+\w+\s*:\s*(?:[\w.]+\s*,\s*)*App\b/.test(text)) return "swiftui";
  if (/didFinishLaunchingWithOptions/.test(text)) return "uikit";
  if (/applicationDidFinishLaunching/.test(text)) return "appkit";
  return null;
}

function detect(repo: Repo): Unit[] {
  const units: Unit[] = [];
  const projects = repo.files.filter((f) => /\.xcodeproj\/project\.pbxproj$/.test(f));
  for (const pbx of projects) {
    const proj = dirOf(pbx); // Shop.xcodeproj
    const dir = dirOf(proj);
    if (insideCrossPlatformApp(repo, dir)) continue;
    const name = baseName(proj).replace(/\.xcodeproj$/, "");
    const sources = filesUnder(repo, dir).filter(
      (f) => f.endsWith(".swift") && !/(^|\/)(Tests?|UITests|\w+Tests|Pods|Carthage|\.build)\//.test(f),
    );
    let entry: string | null = null;
    let kind: ReturnType<typeof swiftEntryKind> = null;
    for (const f of sources) {
      kind = swiftEntryKind(repo.read(f) ?? "");
      if (kind) {
        entry = f;
        break;
      }
    }
    if (units.some((u) => u.dir === dir && u.entry === entry)) continue;
    units.push({
      name: name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "ios",
      dir,
      runtime: "swift",
      framework: kind,
      entry,
      deploy: { kind: "local" },
    });
  }
  return units;
}

/** `import Pagerless` after the file's last top-level import. */
export function addSwiftImport(text: string): string {
  if (/^import\s+Pagerless\s*$/m.test(text)) return text;
  const at = lastMatch(text, /^import\s+\w+/, /^\s*(@main|struct|class|final|enum|extension)\b/);
  return insertAfter(text, at, at < 0 ? ["import Pagerless", ""] : ["import Pagerless"]);
}

/** Starts Pagerless first thing at launch. Null when there is no launch point it can find for sure. */
export function swiftStart(text: string, kind: "swiftui" | "uikit" | "appkit"): string | null {
  if (/\bPagerless\.start\(/.test(text)) return text;
  if (kind === "swiftui") {
    const app = firstMatch(text, /\bstruct\s+\w+\s*:\s*(?:[\w.]+\s*,\s*)*App\b[^{]*\{\s*$/);
    if (app < 0) return null;
    const init = firstMatch(text, /^\s+init\(\)\s*\{\s*$/, app);
    // An init() that belongs to this struct comes before its body; a nested type's would be indented deeper.
    if (init >= 0 && indentOf(lines(text)[init]) === innerIndent(text, app)) {
      return insertAfter(text, init, [`${innerIndent(text, init)}${START}`]);
    }
    const ind = innerIndent(text, app);
    return insertAfter(text, app, [`${ind}init() {`, `${ind}    ${START}`, `${ind}}`, ""]);
  }
  const sig = firstMatch(
    text,
    kind === "uikit" ? /didFinishLaunchingWithOptions/ : /func\s+applicationDidFinishLaunching/,
  );
  if (sig < 0) return null;
  const open = firstMatch(text, /\{\s*$/, sig);
  if (open < 0 || open - sig > 3) return null;
  return insertAfter(text, open, [`${innerIndent(text, open)}${START}`]);
}

function change(repo: Repo, u: Unit): LangChange {
  const out: LangChange = { edits: [], manual: [] };
  const add = `add the Swift package ${SWIFT_PACKAGE_URL} (Xcode: File → Add Package Dependencies…), product Pagerless, to your app target`;
  if (!u.entry || !u.framework || u.framework === "null") {
    out.manual.push(`call Pagerless.start(key:) first thing at launch, and ${add}`);
    return out;
  }
  const before = repo.read(u.entry);
  if (before === null) return out;
  const started = swiftStart(before, u.framework as "swiftui" | "uikit" | "appkit");
  if (started === null) {
    out.manual.push(`call Pagerless.start(key:) first thing at launch in ${u.entry}, and ${add}`);
    return out;
  }
  const after = started === before ? before : addSwiftImport(started);
  if (after !== before) out.edits.push({ path: u.entry, before, after, why: "start Pagerless at launch" });
  // Xcode keeps package dependencies in project.pbxproj, which isn't safe to edit by inserting lines.
  if (after !== before) out.manual.push(add);
  return out;
}

export const swift: Lang = { runtime: "swift", available: false, label: "Swift", detect, change };
