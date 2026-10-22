import type { Client } from "../client.js";
import { alreadyReported, getClient, init as initClient } from "../global.js";
import type { PagerlessOptions } from "../types.js";

/**
 * `pagerless/react-native` (React Native and Expo). First thing in your app entry:
 *
 *   import { init as initPagerless } from "pagerless/react-native";
 *   initPagerless({ key: process.env.EXPO_PUBLIC_PAGERLESS_KEY });
 *
 * Reports JS errors (through ErrorUtils, then RN's own handler runs as before: red box in dev, crash
 * in release, after up to 1.5 s to send a fatal one) and unhandled promise rejections (Hermes).
 * Events wait in memory while the device is offline (no AsyncStorage), retried with backoff, and
 * go out when the app moves to the background (pass AppState). No heartbeats: a closed app is not an outage.
 */

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

interface ErrorUtilsLike {
  getGlobalHandler(): GlobalHandler | undefined;
  setGlobalHandler(handler: GlobalHandler): void;
}

interface RejectionTracker {
  enablePromiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, error: unknown) => void;
    onHandled: (id: number) => void;
  }) => void;
}

/** React Native's AppState. */
export interface AppStateLike {
  addEventListener(type: "change", listener: (state: string) => void): unknown;
}

export interface ReactNativeOptions extends PagerlessOptions {
  /** `AppState` from "react-native": send queued events when the app goes to the background. */
  AppState?: AppStateLike;
  /** Injected for tests. Default: the global ErrorUtils and HermesInternal. */
  errorUtils?: ErrorUtilsLike;
  hermes?: RejectionTracker;
}

const FATAL_FLUSH_MS = 1500;
const INSTALLED = Symbol.for("pagerless.reactNativeInstalled");

function capture(err: unknown, origin: string, fatal: boolean): void {
  try {
    if (alreadyReported(err)) return;
    getClient()?.capture(err, { tags: { handled: "no", origin, ...(fatal ? { fatal: "1" } : {}) } });
  } catch {
    // never throw from an error handler
  }
}

export function installReactNative(options: Pick<ReactNativeOptions, "AppState" | "errorUtils" | "hermes"> = {}): void {
  const g = globalThis as unknown as Record<symbol, unknown> & {
    ErrorUtils?: ErrorUtilsLike;
    HermesInternal?: RejectionTracker;
  };
  if (g[INSTALLED]) return;
  g[INSTALLED] = true;
  const eu = options.errorUtils ?? g.ErrorUtils;
  if (eu && typeof eu.setGlobalHandler === "function") {
    const previous = eu.getGlobalHandler?.();
    eu.setGlobalHandler((error, isFatal) => {
      capture(error, "ErrorUtils", isFatal === true);
      const c = getClient();
      if (!isFatal || !c) {
        previous?.(error, isFatal);
        return;
      }
      // A fatal error ends the app: send first (bounded), then let React Native do what it does.
      let done = false;
      const next = (): void => {
        if (done) return;
        done = true;
        previous?.(error, isFatal);
      };
      setTimeout(next, FATAL_FLUSH_MS + 100);
      c.tick(true);
      c.flush(FATAL_FLUSH_MS, true).then(next, next);
    });
  }
  const hermes = options.hermes ?? g.HermesInternal;
  if (hermes && typeof hermes.enablePromiseRejectionTracker === "function") {
    hermes.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled: (_id, error) => {
        capture(error, "unhandledrejection", false);
        // What React Native's own tracker does in development: a warning.
        try {
          console.warn("Possible unhandled promise rejection:", error);
        } catch {
          // console gone
        }
      },
      onHandled: () => undefined,
    });
  }
  options.AppState?.addEventListener("change", (state) => {
    if (state === "background" || state === "inactive") getClient()?.sendAllNow();
    else if (state === "active") void getClient()?.flush(undefined);
  });
}

export function init(options: ReactNativeOptions = {}): Client | undefined {
  const { AppState, errorUtils, hermes, ...rest } = options;
  const client = initClient({ heartbeat: false, deployMarker: false, timers: true, ...rest });
  if (!client) return undefined;
  try {
    installReactNative({ AppState, errorUtils, hermes });
  } catch {
    // Never break app start.
  }
  return client;
}

export default init;
