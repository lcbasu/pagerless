import { type ConnectorContext, NotSupported } from "@pagerless/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { BadResource, HostHttpError } from "../../http.js";
import { mockFetch, type Reply } from "../a-test-utils.js";
import { clearAwsCredentialCache } from "./aws.js";
import { awsAmplify, awsEcs, awsLambda, lambdaDate, parseAmplifyResource, parseLambdaResource } from "./aws-hosts.js";

const NOW = Date.UTC(2026, 9, 22, 3, 10);
const STS_OK = `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult>
<Credentials><AccessKeyId>ASIATEMP</AccessKeyId><SecretAccessKey>tempsecret</SecretAccessKey>
<SessionToken>tok+en/==</SessionToken><Expiration>2026-10-22T03:25:00Z</Expiration></Credentials>
</AssumeRoleResult></AssumeRoleResponse>`;

function awsCtx(replies: Reply[]) {
  const { fetch, calls } = mockFetch(replies);
  const ctx: ConnectorContext = {
    accessToken: "",
    fetch,
    now: () => NOW,
    aws: {
      roleArn: "arn:aws:iam::111122223333:role/PagerlessFix",
      externalId: "pl-ext-123",
      source: { accessKeyId: "AKIAPAGERLESS", secretAccessKey: "src-secret" },
    },
  };
  return { ctx, calls };
}

const ECS_ARN = "arn:aws:ecs:us-east-1:111122223333:service/prod/web";
const td = (n: number) => `arn:aws:ecs:us-east-1:111122223333:task-definition/web:${n}`;

beforeEach(() => clearAwsCredentialCache());

describe("AWS AssumeRole", () => {
  it("assumes the customer's role with the ExternalId, signed with the source key", async () => {
    const { ctx, calls } = awsCtx([{ body: STS_OK }, { body: {} }]);
    await awsEcs.restart(ctx, ECS_ARN);
    const sts = calls[0];
    expect(sts?.method).toBe("POST");
    expect(sts?.url).toBe("https://sts.us-east-1.amazonaws.com/");
    const form = new URLSearchParams(String(sts?.body));
    expect(Object.fromEntries(form)).toEqual({
      Action: "AssumeRole",
      Version: "2011-06-15",
      RoleArn: "arn:aws:iam::111122223333:role/PagerlessFix",
      RoleSessionName: "pagerless",
      ExternalId: "pl-ext-123",
      DurationSeconds: "900",
    });
    expect(sts?.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAPAGERLESS\/20261022\/us-east-1\/sts\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    // The service call uses the temporary credentials, never the source key.
    expect(calls[1]?.headers.authorization).toContain("Credential=ASIATEMP/20261022/us-east-1/ecs/aws4_request");
    expect(calls[1]?.headers["x-amz-security-token"]).toBe("tok+en/==");
  });

  it("reuses cached role credentials until near expiry", async () => {
    const { ctx, calls } = awsCtx([{ body: STS_OK }, { body: {} }, { body: {} }]);
    await awsEcs.restart(ctx, ECS_ARN);
    await awsEcs.restart(ctx, ECS_ARN);
    expect(calls.map((c) => new URL(c.url).host)).toEqual([
      "sts.us-east-1.amazonaws.com",
      "ecs.us-east-1.amazonaws.com",
      "ecs.us-east-1.amazonaws.com",
    ]);
  });

  it("maps an STS AccessDenied to a plain forbidden error", async () => {
    const { ctx } = awsCtx([
      {
        status: 403,
        body: "<ErrorResponse><Error><Code>AccessDenied</Code><Message>nope</Message></Error></ErrorResponse>",
      },
    ]);
    const err = await awsEcs.restart(ctx, ECS_ARN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostHttpError);
    expect((err as HostHttpError).kind).toBe("forbidden");
    expect((err as HostHttpError).message).toMatch(/ExternalId/);
  });

  it("fails loudly when the account isn't connected", async () => {
    const { fetch } = mockFetch([]);
    const err = await awsEcs.restart({ accessToken: "", fetch, now: () => NOW }, ECS_ARN).catch((e: unknown) => e);
    expect((err as HostHttpError).kind).toBe("auth");
  });
});

describe("aws-ecs", () => {
  it("rejects a resource that isn't a service ARN", async () => {
    const { ctx } = awsCtx([]);
    await expect(awsEcs.restart(ctx, "prod/web")).rejects.toBeInstanceOf(BadResource);
  });

  it("restart forces a new deployment (JSON 1.1 target)", async () => {
    const { ctx, calls } = awsCtx([{ body: STS_OK }, { body: { service: {} } }]);
    const r = await awsEcs.restart(ctx, ECS_ARN);
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://ecs.us-east-1.amazonaws.com/",
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": "AmazonEC2ContainerServiceV20141113.UpdateService",
      },
      body: { cluster: "prod", service: "web", forceNewDeployment: true },
    });
    expect(calls[1]?.headers.authorization).toContain(
      "SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target",
    );
    expect(r.ok).toBe(true);
  });

  it("lists task definition revisions and undoes to the previous one", async () => {
    const { ctx, calls } = awsCtx([
      { body: STS_OK },
      { body: { services: [{ taskDefinition: td(42), desiredCount: 2 }] } },
      { body: { taskDefinitionArns: [td(42), td(41), td(40)] } },
      { body: { taskDefinition: { registeredAt: 1761102480 } } },
      { body: { taskDefinition: { registeredAt: 1761098880 } } },
      { body: { taskDefinition: { registeredAt: 1761095280.5 } } },
      { body: {} },
    ]);
    const r = await awsEcs.undo(ctx, ECS_ARN, "");
    expect(calls[2]?.body).toEqual({ familyPrefix: "web", sort: "DESC", status: "ACTIVE", maxResults: 10 });
    expect(calls[6]?.body).toEqual({
      cluster: "prod",
      service: "web",
      taskDefinition: td(41),
      forceNewDeployment: true,
    });
    expect(r.detail).toBe('AWS ECS is going back to "Version 41 of web".');
  });

  it("scale multiplies desiredCount", async () => {
    const { ctx, calls } = awsCtx([
      { body: STS_OK },
      { body: { services: [{ taskDefinition: td(42), desiredCount: 3 }] } },
      { body: {} },
    ]);
    const r = await awsEcs.scale(ctx, ECS_ARN, 2);
    expect(calls[2]?.body).toEqual({ cluster: "prod", service: "web", desiredCount: 6 });
    expect(r.detail).toBe("AWS ECS now runs 6 tasks.");
  });

  it("a missing service is a typed not_found", async () => {
    const { ctx } = awsCtx([{ body: STS_OK }, { body: { services: [], failures: [{ reason: "MISSING" }] } }]);
    const err = await awsEcs.scale(ctx, ECS_ARN, 2).catch((e: unknown) => e);
    expect((err as HostHttpError).kind).toBe("not_found");
  });
});

const FN = "arn:aws:lambda:eu-west-1:111122223333:function:checkout:live";

describe("aws-lambda", () => {
  it("parses function + alias and refuses numeric qualifiers", () => {
    expect(parseLambdaResource(FN)).toEqual({ region: "eu-west-1", name: "checkout", alias: "live" });
    expect(() => parseLambdaResource("arn:aws:lambda:eu-west-1:1:function:checkout:7")).toThrow(BadResource);
    expect(() => parseLambdaResource("arn:aws:lambda:eu-west-1:1:function:checkout")).toThrow(BadResource);
  });

  it("reads Lambda's +0000 dates", () => {
    expect(lambdaDate("2026-10-22T03:08:00.000+0000")).toBe(Date.UTC(2026, 9, 22, 3, 8));
  });

  it("lists versions (paged, newest first, live from alias)", async () => {
    const { ctx, calls } = awsCtx([
      { body: STS_OK },
      { body: { FunctionVersion: "3" } },
      {
        body: {
          Versions: [
            { Version: "$LATEST", LastModified: "2026-10-22T03:08:00.000+0000" },
            { Version: "1", LastModified: "2026-10-20T03:08:00.000+0000" },
          ],
          NextMarker: "m1",
        },
      },
      {
        body: {
          Versions: [
            { Version: "2", LastModified: "2026-10-21T03:08:00.000+0000", Description: "fix tax" },
            { Version: "3", LastModified: "2026-10-22T03:08:00.000+0000" },
          ],
        },
      },
    ]);
    const v = await awsLambda.listVersions(ctx, FN);
    expect(calls[1]?.url).toBe("https://lambda.eu-west-1.amazonaws.com/2015-03-31/functions/checkout/aliases/live");
    expect(calls[2]?.url).toBe(
      "https://lambda.eu-west-1.amazonaws.com/2015-03-31/functions/checkout/versions?MaxItems=50",
    );
    expect(calls[3]?.url).toContain("Marker=m1");
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["3", true, "Version 3"],
      ["2", false, "fix tax"],
      ["1", false, "Version 1"],
    ]);
  });

  it("undo points the alias at the chosen version and clears weighted routing", async () => {
    const { ctx, calls } = awsCtx([{ body: STS_OK }, { body: {} }]);
    await awsLambda.undo(ctx, FN, "2");
    expect(calls[1]).toMatchObject({
      method: "PUT",
      url: "https://lambda.eu-west-1.amazonaws.com/2015-03-31/functions/checkout/aliases/live",
      body: { FunctionVersion: "2", RoutingConfig: { AdditionalVersionWeights: {} } },
    });
    expect(calls[1]?.headers.authorization).toContain("/eu-west-1/lambda/aws4_request");
  });

  it("scale raises reserved concurrency, or says so when there is no cap", async () => {
    const a = awsCtx([{ body: STS_OK }, { body: { ReservedConcurrentExecutions: 10 } }, { body: {} }]);
    expect((await awsLambda.scale(a.ctx, FN, 1.5)).ok).toBe(true);
    expect(a.calls[2]).toMatchObject({
      method: "PUT",
      url: "https://lambda.eu-west-1.amazonaws.com/2017-10-31/functions/checkout/concurrency",
      body: { ReservedConcurrentExecutions: 15 },
    });
    const b = awsCtx([{ body: {} }]);
    const r = await awsLambda.scale(b.ctx, FN, 2);
    expect(r.ok).toBe(false);
    expect(b.calls).toHaveLength(1);
  });

  it("restart is not supported", async () => {
    const { ctx } = awsCtx([]);
    await expect(awsLambda.restart(ctx, FN)).rejects.toBeInstanceOf(NotSupported);
  });
});

const AMP = "arn:aws:amplify:us-west-2:111122223333:apps/d1abc2def/branches/feature/new-cart";

describe("aws-amplify", () => {
  it("keeps slashes in branch names", () => {
    expect(parseAmplifyResource(AMP)).toEqual({ region: "us-west-2", appId: "d1abc2def", branch: "feature/new-cart" });
  });

  it("lists successful jobs and re-runs the previous good one", async () => {
    const { ctx, calls } = awsCtx([
      { body: STS_OK },
      {
        body: {
          jobSummaries: [
            { jobId: "12", status: "FAILED", startTime: 1761102500 },
            { jobId: "11", status: "SUCCEED", commitMessage: "New cart", startTime: 1761102480 },
            { jobId: "10", status: "SUCCEED", commitId: "abcdef1234", startTime: 1761095280 },
          ],
        },
      },
      { body: { jobSummary: { jobId: "13" } } },
    ]);
    const r = await awsAmplify.undo(ctx, AMP, "");
    expect(calls[1]?.url).toBe(
      "https://amplify.us-west-2.amazonaws.com/apps/d1abc2def/branches/feature%2Fnew-cart/jobs?maxResults=20",
    );
    // The branch's "/" is encoded once on the wire and twice in the canonical path; the signature must still be valid.
    expect(calls[2]).toMatchObject({
      method: "POST",
      url: "https://amplify.us-west-2.amazonaws.com/apps/d1abc2def/branches/feature%2Fnew-cart/jobs",
      body: { jobType: "RETRY", jobId: "10", jobReason: "Pagerless undo" },
    });
    expect(r.detail).toBe('AWS Amplify is rebuilding and publishing "Build 10 (abcdef1)" again.');
  });

  it("restart and scale are not supported", async () => {
    const { ctx } = awsCtx([]);
    await expect(awsAmplify.restart(ctx, AMP)).rejects.toBeInstanceOf(NotSupported);
    await expect(awsAmplify.scale(ctx, AMP, 2)).rejects.toBeInstanceOf(NotSupported);
    expect(awsAmplify.capabilities).toEqual({ undo: true, restart: false, scale: false, events: true });
  });
});
