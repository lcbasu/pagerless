import { type Connector, NotSupported } from "@pagerless/schema";

/**
 * Expo EAS Update (docs.expo.dev/eas-update). Rolling an update back is only possible from the EAS CLI
 * (`eas update:republish`, `eas update:roll-back-to-embedded`); there is no documented public REST API for it,
 * and apps have no server to restart or scale. Every operation is NotSupported; the guided fix lives in
 * guides.ts (hostId "expo").
 */
const hostId = "expo";

export const expo: Connector = {
  hostId,
  capabilities: { undo: false, restart: false, scale: false, events: false },
  async listVersions() {
    throw new NotSupported(hostId, "listVersions");
  },
  async undo() {
    throw new NotSupported(hostId, "undo");
  },
  async restart() {
    throw new NotSupported(hostId, "restart");
  },
  async scale() {
    throw new NotSupported(hostId, "scale");
  },
};
