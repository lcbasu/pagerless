import type { Connector } from "@pagerless/schema";
import { hostsA } from "./hosts/a.js";
import { hostsB } from "./hosts/b.js";

/** Registry of all host connectors, keyed by hostId. Each agent appends only to its own hosts file. */
export const connectors: ReadonlyMap<string, Connector> = new Map([...hostsA, ...hostsB].map((c) => [c.hostId, c]));

export function getConnector(hostId: string): Connector | undefined {
  return connectors.get(hostId);
}

export { type ConnectInfo, connectA, fillAuthorizeUrl } from "./hosts/a.js";
export { BadResource, HostHttpError, type HttpErrorKind } from "./http.js";
