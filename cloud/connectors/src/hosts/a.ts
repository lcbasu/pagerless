import type { Connector } from "@pagerless/schema";
import { appwrite, appwriteConnect } from "./a-appwrite.js";
import { cloudflare, cloudflareConnect } from "./a-cloudflare.js";
import type { ConnectInfo } from "./a-common.js";
import { convex, convexConnect } from "./a-convex.js";
import { digitalocean, digitaloceanConnect } from "./a-digitalocean.js";
import { fakeHost, fakeHostConnect } from "./a-fake-host.js";
import { heroku, herokuConnect } from "./a-heroku.js";
import { huggingface, huggingfaceConnect } from "./a-huggingface.js";
import { lovable, lovableConnect } from "./a-lovable.js";
import { netlify, netlifyConnect } from "./a-netlify.js";
import { railway, railwayConnect } from "./a-railway.js";
import { vercel, vercelConnect } from "./a-vercel.js";

export type { ConnectInfo } from "./a-common.js";
export { fillAuthorizeUrl } from "./a-common.js";
export { convex } from "./a-convex.js";
export { createFakeHostConnector } from "./a-fake-host.js";
export { lovable } from "./a-lovable.js";

/** OAuth hosts (agent A): fake-host, Vercel, Netlify, Cloudflare, Railway, Heroku, DigitalOcean, Hugging Face, Convex, Lovable, Appwrite. */
export const hostsA: Connector[] = [
  fakeHost,
  vercel,
  netlify,
  cloudflare,
  railway,
  heroku,
  digitalocean,
  huggingface,
  convex,
  lovable,
  appwrite,
];

/** How each agent-A host is connected (OAuth template + scopes, or a pasted token), keyed by hostId. */
export const connectA: Readonly<Record<string, ConnectInfo>> = {
  "fake-host": fakeHostConnect,
  vercel: vercelConnect,
  netlify: netlifyConnect,
  cloudflare: cloudflareConnect,
  railway: railwayConnect,
  heroku: herokuConnect,
  digitalocean: digitaloceanConnect,
  huggingface: huggingfaceConnect,
  convex: convexConnect,
  lovable: lovableConnect,
  appwrite: appwriteConnect,
};
