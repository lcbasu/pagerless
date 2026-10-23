/**
 * AWS messages shaped like the real ones (field names and nesting as AWS sends them), for the
 * "proofsource" app: an ECS service "proofsource-api-api" on cluster "proofsource", alarms on it and on
 * a Lambda function. Account and ids are made up.
 */

export const ACCOUNT = "111122223333";
const TASK_ID = "0f1e2d3c4b5a49788796a5b4c3d2e1f0";
const CLUSTER_ARN = `arn:aws:ecs:us-east-1:${ACCOUNT}:cluster/proofsource`;
const TASK_ARN = `arn:aws:ecs:us-east-1:${ACCOUNT}:task/proofsource/${TASK_ID}`;

/** EventBridge "ECS Task State Change": the api container exited with code 2. */
export function ecsTaskStopped(detail: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "0",
    id: "3317b2af-7005-947d-b652-f55e762e571a",
    "detail-type": "ECS Task State Change",
    source: "aws.ecs",
    account: ACCOUNT,
    time: "2026-10-22T08:15:02Z",
    region: "us-east-1",
    resources: [TASK_ARN],
    detail: {
      attachments: [],
      availabilityZone: "us-east-1a",
      clusterArn: CLUSTER_ARN,
      containers: [
        {
          containerArn: `arn:aws:ecs:us-east-1:${ACCOUNT}:container/proofsource/${TASK_ID}/5b1c4a0e`,
          exitCode: 2,
          lastStatus: "STOPPED",
          name: "api",
          image: `${ACCOUNT}.dkr.ecr.us-east-1.amazonaws.com/proofsource-api:3f2a1b9`,
          runtimeId: `${TASK_ID}-1234567890`,
          taskArn: TASK_ARN,
          networkInterfaces: [{ attachmentId: "a1", privateIpv4Address: "10.0.1.23" }],
          cpu: "0",
        },
      ],
      cpu: "512",
      createdAt: "2026-10-22T08:10:01.123Z",
      desiredStatus: "STOPPED",
      executionStoppedAt: "2026-10-22T08:15:00.456Z",
      group: "service:proofsource-api-api",
      launchType: "FARGATE",
      lastStatus: "STOPPED",
      memory: "1024",
      platformVersion: "1.4.0",
      startedBy: "ecs-svc/1234567890123456789",
      stopCode: "EssentialContainerExited",
      stoppedAt: "2026-10-22T08:15:01.789Z",
      stoppedReason: "Essential container in task exited",
      stoppingAt: "2026-10-22T08:15:00.500Z",
      taskArn: TASK_ARN,
      taskDefinitionArn: `arn:aws:ecs:us-east-1:${ACCOUNT}:task-definition/proofsource-api-api:42`,
      updatedAt: "2026-10-22T08:15:01.789Z",
      version: 5,
      ...detail,
    },
  };
}

/** The replacement task coming up. */
export function ecsTaskRunning(): Record<string, unknown> {
  return ecsTaskStopped({
    containers: [{ name: "api", lastStatus: "RUNNING", taskArn: TASK_ARN }],
    desiredStatus: "RUNNING",
    lastStatus: "RUNNING",
    stopCode: undefined,
    stoppedReason: undefined,
  });
}

/** SNS alarm action: ECS service CPU too high (ServiceName + ClusterName dimensions). */
export function ecsCpuAlarm(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    AlarmName: "proofsource-api-vendor-balance-low-openai",
    AlarmDescription: "OpenAI balance is low",
    AWSAccountId: ACCOUNT,
    AlarmConfigurationUpdatedTimestamp: "2026-10-01T10:00:00.000+0000",
    NewStateValue: "ALARM",
    NewStateReason:
      "Threshold Crossed: 1 out of the last 1 datapoints [91.5 (22/10/26 08:14:00)] was greater than the threshold (80.0) (minimum 1 datapoint for OK -> ALARM transition).",
    StateChangeTime: "2026-10-22T08:15:02.123+0000",
    Region: "US East (N. Virginia)",
    AlarmArn: `arn:aws:cloudwatch:us-east-1:${ACCOUNT}:alarm:proofsource-api-vendor-balance-low-openai`,
    OldStateValue: "OK",
    OKActions: [],
    AlarmActions: [`arn:aws:sns:us-east-1:${ACCOUNT}:proofsource-alarms`],
    InsufficientDataActions: [],
    Trigger: {
      MetricName: "CPUUtilization",
      Namespace: "AWS/ECS",
      StatisticType: "Statistic",
      Statistic: "AVERAGE",
      Unit: null,
      Dimensions: [
        { value: "proofsource-api-api", name: "ServiceName" },
        { value: "proofsource", name: "ClusterName" },
      ],
      Period: 60,
      EvaluationPeriods: 1,
      DatapointsToAlarm: 1,
      ComparisonOperator: "GreaterThanThreshold",
      Threshold: 80.0,
      TreatMissingData: "missing",
      EvaluateLowSampleCountPercentile: "",
    },
    ...over,
  };
}

/** SNS alarm action: Lambda errors (FunctionName dimension). */
export function lambdaErrorsAlarm(): Record<string, unknown> {
  return ecsCpuAlarm({
    AlarmName: "proofsource-api-listicle-sweep-paying-org-unfunded",
    AlarmArn: `arn:aws:cloudwatch:us-east-1:${ACCOUNT}:alarm:proofsource-api-listicle-sweep-paying-org-unfunded`,
    NewStateReason:
      "Threshold Crossed: 1 datapoint [3.0 (22/10/26 08:14:00)] was greater than or equal to the threshold (1.0).",
    Trigger: {
      MetricName: "Errors",
      Namespace: "AWS/Lambda",
      StatisticType: "Statistic",
      Statistic: "SUM",
      Unit: null,
      Dimensions: [{ value: "proofsource-listicle-sweep", name: "FunctionName" }],
      Period: 300,
      EvaluationPeriods: 1,
      ComparisonOperator: "GreaterThanOrEqualToThreshold",
      Threshold: 1.0,
      TreatMissingData: "notBreaching",
      EvaluateLowSampleCountPercentile: "",
    },
  });
}

/** EventBridge "CloudWatch Alarm State Change" for a custom metric with no naming dimension. */
export function ebAlarmNoDimensions(value: "ALARM" | "OK", previous: "ALARM" | "OK"): Record<string, unknown> {
  const name = "proofsource-api-deploy-health";
  return {
    version: "0",
    id: "c4c1c1c9-6542-e61b-6ef0-8c4d36933a92",
    "detail-type": "CloudWatch Alarm State Change",
    source: "aws.cloudwatch",
    account: ACCOUNT,
    time: "2026-10-22T08:20:02Z",
    region: "us-east-1",
    resources: [`arn:aws:cloudwatch:us-east-1:${ACCOUNT}:alarm:${name}`],
    detail: {
      alarmName: name,
      state: {
        value,
        reason: "Threshold Crossed: 1 datapoint [0.0 (22/10/26 08:19:00)] was less than the threshold (1.0).",
        timestamp: "2026-10-22T08:20:02.000+0000",
      },
      previousState: { value: previous, reason: "earlier", timestamp: "2026-10-22T08:00:02.000+0000" },
      configuration: {
        description: "Deploys report healthy",
        metrics: [
          {
            id: "m1",
            metricStat: {
              metric: { namespace: "Proofsource", name: "DeployHealthy", dimensions: { Stage: "prod" } },
              period: 300,
              stat: "Minimum",
            },
            returnData: true,
          },
        ],
      },
    },
  };
}
