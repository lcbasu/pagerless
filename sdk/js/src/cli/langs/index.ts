import { android } from "./android.js";
import { extension } from "./extension.js";
import { flutter } from "./flutter.js";
import { swift } from "./swift.js";
import type { DeviceRuntime, Lang } from "./types.js";

/** Apps on people's devices that connect wires. A new language is one file here plus one line below. */
// biome-ignore format: one line per language keeps additions conflict-free
export const LANGS: readonly Lang[] = [
  swift,
  android,
  flutter,
  extension,
];

export function langOf(runtime: string): Lang | undefined {
  return LANGS.find((l) => l.runtime === runtime);
}

/** Its SDK is published (or PAGERLESS_PREVIEW_SDKS=1, for trying one before it is). */
export function usable(lang: Lang | undefined): boolean {
  return !!lang && (lang.available || process.env.PAGERLESS_PREVIEW_SDKS === "1");
}

export function isDevice(runtime: string): runtime is DeviceRuntime {
  return langOf(runtime) !== undefined;
}

export { CLIENT_KEY_RE, CLIENT_KEY_SLOT, type DeviceRuntime, type Lang } from "./types.js";
