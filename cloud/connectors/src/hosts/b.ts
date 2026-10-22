import type { Connector } from "@pagerless/schema";
import { awsAmplify, awsEcs, awsLambda } from "./b/aws-hosts.js";
import { coolify } from "./b/coolify.js";
import { fly } from "./b/fly.js";
import { northflank } from "./b/northflank.js";
import { render } from "./b/render.js";

/** Token and cloud-role hosts (agent B): Render, Fly.io, Northflank, Coolify, Neon, Supabase, Koyeb, Expo, AWS, Google Cloud, Azure. */
export const hostsB: Connector[] = [render, fly, northflank, coolify, awsEcs, awsLambda, awsAmplify];
