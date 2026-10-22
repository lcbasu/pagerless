import type { Connector } from "@pagerless/schema";
import type { ConnectInfo } from "./a-common.js";
import { fakeHost, fakeHostConnect } from "./a-fake-host.js";
import { heroku, herokuConnect } from "./a-heroku.js";
import { netlify, netlifyConnect } from "./a-netlify.js";

export type { ConnectInfo } from "./a-common.js";
export { fillAuthorizeUrl } from "./a-common.js";

/** OAuth hosts (agent A): fake-host, Vercel, Netlify, Cloudflare, Railway, Heroku, DigitalOcean, Hugging Face, Convex, Lovable, Appwrite. */
export const hostsA: Connector[] = [fakeHost, netlify, heroku];

/** How each agent-A host is connected (OAuth template + scopes, or a pasted token), keyed by hostId. */
export const connectA: Readonly<Record<string, ConnectInfo>> = {
  "fake-host": fakeHostConnect,
  netlify: netlifyConnect,
  heroku: herokuConnect,
};
