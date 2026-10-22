import type { Connector } from "@pagerless/schema";
import { awsAmplify, awsEcs, awsLambda } from "./b/aws-hosts.js";
import { coolify } from "./b/coolify.js";
import { expo } from "./b/expo.js";
import { fly } from "./b/fly.js";
import { koyeb } from "./b/koyeb.js";
import { neon } from "./b/neon.js";
import { northflank } from "./b/northflank.js";
import { render } from "./b/render.js";
import { supabase } from "./b/supabase.js";

/** Token and cloud-role hosts (agent B): Render, Fly.io, Northflank, Coolify, Neon, Supabase, Koyeb, Expo, AWS, Google Cloud, Azure. */
export const hostsB: Connector[] = [
  render,
  fly,
  northflank,
  coolify,
  neon,
  supabase,
  koyeb,
  expo,
  awsEcs,
  awsLambda,
  awsAmplify,
];
