import type { Connector } from "@pagerless/schema";
import type { ConnectInfo } from "./a-common.js";
import { awsAmplify, awsEcs, awsLambda } from "./b/aws-hosts.js";
import { azureAppService, azureContainerApps } from "./b/azure.js";
import { coolify } from "./b/coolify.js";
import { expo } from "./b/expo.js";
import { fly } from "./b/fly.js";
import { firebaseHosting, gcpCloudRun } from "./b/google.js";
import { koyeb } from "./b/koyeb.js";
import { neon } from "./b/neon.js";
import { northflank } from "./b/northflank.js";
import { render } from "./b/render.js";
import { supabase } from "./b/supabase.js";

export { agentHandoff, type Guide, type GuideFix, getGuide, guides } from "./b/guides.js";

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
  gcpCloudRun,
  firebaseHosting,
  azureAppService,
  azureContainerApps,
];

/** Cloud accounts: the customer grants Pagerless a role in their own cloud instead of pasting a token. */
export type CloudRoleConnect = {
  kind: "cloud-role";
  provider: "aws" | "gcp" | "azure";
  /** What the customer sets up, in plain words. */
  grant: string;
  /** Least-privilege permissions the role needs for undo/restart/scale. */
  permissions: readonly string[];
  resource: string;
  helpUrl: string;
};

export type ConnectInfoB = ConnectInfo | CloudRoleConnect;

const token = (tokenLabel: string, helpUrl: string, resource: string, notes?: string): ConnectInfo => ({
  kind: "token",
  tokenLabel,
  helpUrl,
  resource,
  ...(notes ? { notes } : {}),
});

const AWS_ROLE = "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_create_for-user_externalid.html";
const AWS_GRANT = "Create an IAM role Pagerless can assume, with the ExternalId we show you.";
const GOOGLE = "https://cloud.google.com/iam/docs/granting-changing-revoking-access";
const GOOGLE_GRANT = "Sign in with Google, or grant the Pagerless service account a role on the project.";
const AZURE = "https://learn.microsoft.com/azure/role-based-access-control/role-assignments-portal";
const AZURE_GRANT = "Approve the Pagerless app in Microsoft Entra and give it a role on the app.";

/** How each agent-B host is connected, keyed by hostId. */
export const connectB: Readonly<Record<string, ConnectInfoB>> = {
  render: token("Render API key", "https://render.com/docs/api#1-create-an-api-key", "<service id, srv-...>"),
  fly: token("Fly.io deploy token for the app", "https://fly.io/docs/security/tokens/", "<app name>"),
  northflank: token(
    "Northflank API token",
    "https://northflank.com/docs/v1/api/use-the-api",
    "<projectId>/<serviceId>",
  ),
  coolify: token(
    "Coolify API token (Keys & Tokens → API tokens)",
    "https://coolify.io/docs/api-reference/authorization",
    "<application uuid>",
    "Self-hosted: also give your Coolify URL. Rollback needs Coolify v4.3 or newer.",
  ),
  neon: token("Neon API key", "https://neon.com/docs/manage/api-keys", "<projectId>/<branchId>"),
  supabase: token(
    "Supabase access token",
    "https://supabase.com/dashboard/account/tokens",
    "<project ref>",
    "Changing compute size changes your Supabase bill.",
  ),
  koyeb: token("Koyeb API token", "https://www.koyeb.com/docs/reference/api#authentication", "<service id>"),
  expo: token(
    "Expo access token",
    "https://docs.expo.dev/accounts/programmatic-access/",
    "<project id>",
    "Used for alerts only; undo is a guided step.",
  ),
  "aws-ecs": {
    kind: "cloud-role",
    provider: "aws",
    grant: AWS_GRANT,
    permissions: [
      "ecs:DescribeServices",
      "ecs:ListTaskDefinitions",
      "ecs:DescribeTaskDefinition",
      "ecs:UpdateService",
      "iam:PassRole (only for the service's task and execution roles)",
    ],
    resource: "arn:aws:ecs:<region>:<account>:service/<cluster>/<service>",
    helpUrl: AWS_ROLE,
  },
  "aws-lambda": {
    kind: "cloud-role",
    provider: "aws",
    grant: AWS_GRANT,
    permissions: [
      "lambda:ListVersionsByFunction",
      "lambda:GetAlias",
      "lambda:UpdateAlias",
      "lambda:GetFunctionConcurrency",
      "lambda:PutFunctionConcurrency",
    ],
    resource: "arn:aws:lambda:<region>:<account>:function:<name>:<alias>",
    helpUrl: AWS_ROLE,
  },
  "aws-amplify": {
    kind: "cloud-role",
    provider: "aws",
    grant: AWS_GRANT,
    permissions: ["amplify:ListJobs", "amplify:StartJob"],
    resource: "arn:aws:amplify:<region>:<account>:apps/<appId>/branches/<branch>",
    helpUrl: AWS_ROLE,
  },
  "gcp-cloud-run": {
    kind: "cloud-role",
    provider: "gcp",
    grant: GOOGLE_GRANT,
    permissions: ["roles/run.developer", "roles/iam.serviceAccountUser (on the service's runtime account)"],
    resource: "projects/<project>/locations/<region>/services/<service>",
    helpUrl: GOOGLE,
  },
  "firebase-hosting": {
    kind: "cloud-role",
    provider: "gcp",
    grant: GOOGLE_GRANT,
    permissions: ["roles/firebasehosting.admin"],
    resource: "sites/<site> or sites/<site>/channels/<channel>",
    helpUrl: GOOGLE,
  },
  "azure-app-service": {
    kind: "cloud-role",
    provider: "azure",
    grant: AZURE_GRANT,
    permissions: ["Website Contributor (on the app)", "Web Plan Contributor (on its plan, for capacity)"],
    resource: "/subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.Web/sites/<app>",
    helpUrl: AZURE,
  },
  "azure-container-apps": {
    kind: "cloud-role",
    provider: "azure",
    grant: AZURE_GRANT,
    permissions: ["Container Apps Contributor (on the container app)"],
    resource: "/subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.App/containerApps/<app>",
    helpUrl: AZURE,
  },
};
