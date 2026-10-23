import type { IngestEvent } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import {
  activityServiceOf,
  capTags,
  isLoggedSignal,
  MAX_TAGS,
  parseWatchers,
  platformOf,
  signalKindOf,
  signalTitle,
  watcherOf,
  withWatcher,
} from "./activity.js";

const e = (over: Partial<IngestEvent>): IngestEvent => ({
  v: 1,
  id: "evt_00000001",
  type: "error",
  ts: 0,
  service: "api",
  env: "production",
  count: 1,
  ...over,
});

describe("signalKindOf", () => {
  it("derives the kind from the event when ingest didn't tag one", () => {
    expect(signalKindOf(e({ error: { type: "TypeError", message: "x" } }))).toBe("error");
    expect(signalKindOf(e({ type: "metric", status: 502 }))).toBe("http_errors");
    expect(signalKindOf(e({ type: "deploy", release: "v1" }))).toBe("deploy");
    expect(signalKindOf(e({ type: "checkin", checkin: { slug: "job", status: "ok" } }))).toBe("checkin");
    expect(signalKindOf(e({ type: "checkin", checkin: { slug: "job", status: "failed" } }))).toBe("checkin_failed");
    expect(signalKindOf(e({ type: "resolve", tags: { alarm: "a" } }))).toBe("alarm_ok");
    expect(signalKindOf(e({ type: "resolve" }))).toBe("resolved");
    expect(signalKindOf(e({ type: "custom", tags: { source: "aws.cloudwatch", alarm: "a" } }))).toBe("alarm");
    expect(signalKindOf(e({ type: "custom", tags: { source: "aws.health" } }))).toBe("aws_event");
    expect(signalKindOf(e({ type: "custom", title: "Order stuck" }))).toBe("event");
    const ecs = (s: string, type: IngestEvent["type"] = "custom") =>
      e({ type, tags: { source: "aws.ecs" }, error: { type: "EventBridge event", message: `{"lastStatus":"${s}"}` } });
    expect(signalKindOf(ecs("STOPPED"))).toBe("task_stopped");
    expect(signalKindOf(ecs("RUNNING"))).toBe("task_running");
    expect(signalKindOf(ecs("RUNNING", "resolve"))).toBe("task_running");
  });

  it("takes a known tags.kind, but never files an error or metric as a recovery", () => {
    expect(signalKindOf(e({ type: "resolve", tags: { kind: "task_running" } }))).toBe("task_running");
    expect(signalKindOf(e({ type: "custom", tags: { kind: "aws_event" } }))).toBe("aws_event");
    expect(signalKindOf(e({ tags: { kind: "nonsense" } }))).toBe("error");
    expect(signalKindOf(e({ tags: { kind: "task_running" } }))).toBe("error");
    expect(signalKindOf(e({ type: "metric", status: 500, tags: { kind: "alarm_ok" } }))).toBe("http_errors");
  });
});

describe("what is logged and where", () => {
  it("skips heartbeats and successful request metrics", () => {
    expect(isLoggedSignal(e({ type: "heartbeat" }))).toBe(false);
    expect(isLoggedSignal(e({ type: "metric", status: 200 }))).toBe(false);
    expect(isLoggedSignal(e({ type: "metric", status: 500 }))).toBe(true);
    expect(isLoggedSignal(e({ type: "resolve" }))).toBe(true);
  });

  it("files job runs under job:<slug>", () => {
    expect(activityServiceOf(e({ type: "checkin", checkin: { slug: "backup", status: "ok" } }))).toBe("job:backup");
    expect(activityServiceOf(e({}))).toBe("api");
  });

  it("titles are plain, scrubbed and capped", () => {
    expect(signalTitle(e({ type: "metric", status: 503, count: 3, route: "/pay" }), "http_errors")).toBe(
      "3 requests failed with 503 on /pay",
    );
    expect(signalTitle(e({ error: { type: "E", message: "token=abc123 for a@b.co" } }), "error")).toBe(
      "E: token=[redacted] for [email]",
    );
    expect(signalTitle(e({ title: "x".repeat(500) }), "event").length).toBeLessThanOrEqual(200);
  });
});

describe("tags, platform and watchers", () => {
  it("caps tags again", () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, "v".repeat(300)]));
    const out = capTags(many);
    expect(Object.keys(out)).toHaveLength(MAX_TAGS);
    expect(Object.values(out).every((v) => v.length <= 256)).toBe(true);
  });

  it("reads the platform from service_platform, else the AWS source", () => {
    expect(platformOf({ service_platform: "ECS" })).toBe("ecs");
    expect(platformOf({ source: "aws.lambda" })).toBe("lambda");
    expect(platformOf({ namespace: "AWS/ECS" })).toBe("ecs");
    expect(platformOf({ source: "aws.cloudwatch" })).toBe("aws");
    expect(platformOf({ source: "stripe" })).toBeNull();
  });

  it("names alarms and AWS rules, never a Sentry rule", () => {
    expect(watcherOf({ alarm: "api-5xx" })).toEqual({ kind: "alarm", name: "api-5xx" });
    expect(watcherOf({ source: "aws.events", rule: "nightly" })).toEqual({ kind: "aws_rule", name: "nightly" });
    expect(watcherOf({ aws_rule: "r" })).toEqual({ kind: "aws_rule", name: "r" });
    expect(watcherOf({ rule: "sentry-rule" })).toBeNull();
  });

  it("keeps watcher lists unique and bounded; unreadable lists are empty", () => {
    const one = withWatcher([], { kind: "alarm", name: "a" });
    expect(withWatcher(one, { kind: "alarm", name: "a" })).toEqual(one);
    const full = Array.from({ length: 50 }, (_, i) => ({ kind: "alarm" as const, name: `a${i}` }));
    expect(withWatcher(full, { kind: "alarm", name: "new" })).toHaveLength(50);
    expect(parseWatchers("not json")).toEqual([]);
    expect(parseWatchers('[{"kind":"alarm","name":"a"},{"kind":"x"}]')).toEqual([{ kind: "alarm", name: "a" }]);
  });
});
