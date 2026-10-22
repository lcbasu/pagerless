/**
 * Type-only view of @pagerless/connectors for this package's typecheck (tsconfig `paths`).
 * The connectors source is checked by its own package under the DOM lib; under workers-types some
 * host adapters don't typecheck yet, which would block this package. Runtime uses the real module.
 */
import type { Connector } from "@pagerless/schema";

export declare function getConnector(hostId: string): Connector | undefined;
