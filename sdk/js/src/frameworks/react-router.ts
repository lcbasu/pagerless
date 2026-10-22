import { type HandleErrorArgs, handlerFor } from "./remix.js";

/** `pagerless/react-router`: `export { handleError } from "pagerless/react-router";` in app/entry.server.tsx. */
export type { HandleErrorArgs } from "./remix.js";

export const handleError: (error: unknown, args?: HandleErrorArgs) => void = handlerFor("react-router");

export default handleError;
