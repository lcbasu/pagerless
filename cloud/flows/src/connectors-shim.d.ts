/**
 * Type-only view of @pagerless/connectors for this package's typecheck (tsconfig `paths`).
 * The connectors source is checked by its own package under the DOM lib; under workers-types some
 * host adapters don't typecheck yet, which would block this package. Runtime uses the real module.
 * Keep in sync with cloud/connectors/src/index.ts for the names used here.
 */
import type { Connector } from "@pagerless/schema";

export declare function getConnector(hostId: string): Connector | undefined;

export type GuideFix = "undo" | "restart";
export type Guide = {
  hostId: string;
  hostName: string;
  why: string;
  steps: Readonly<Record<GuideFix, readonly string[]>>;
  cautions: readonly string[];
  docsUrl: string;
  confidence: "high" | "moderate";
};
export declare function getGuide(hostId: string): Guide | undefined;
