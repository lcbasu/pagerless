import { describe, expect, it } from "vitest";
import {
  goCode,
  goEvery,
  goPkgName,
  goRequires,
  goUnit,
  temporalSchedules,
  wireGrpcClients,
  wireGrpcServer,
  wireRouter,
  wireSlog,
  wireTemporalClient,
  wireTemporalWorker,
} from "./golang.js";
import { memoryRepo } from "./repo.js";

const text = (r: ReturnType<typeof wireRouter>) =>
  r && "text" in r ? r.text : `MANUAL ${r && "manual" in r ? r.manual : "null"}`;

/** Lines of `after` that aren't in `before`, and lines of `before` gone from `after` (insert-only means none). */
function delta(before: string, after: string): { added: string[]; removed: string[] } {
  const b = before.split("\n");
  const a = after.split("\n");
  const removed = b.filter((l) => !a.includes(l));
  const added = a.filter((l) => !b.includes(l));
  return { added, removed };
}

describe("routers: the adapter goes inside the app's recovery, before its routes", () => {
  it("Gin with its own Recovery: right after it, never before the first route", () => {
    const src = [
      "func newRouter() *gin.Engine {",
      "\tr := gin.New()",
      "\tr.Use(handler.ServerErrorLogger())",
      "\t// recovery below",
      "\tr.Use(handler.Recovery())",
      "\tr.Use(cors(",
      "\t\tallowed,",
      "\t))",
      '\tr.GET("/healthz", ok)',
      "\tr.Use(late())",
      "\treturn r",
      "}",
      "",
    ].join("\n");
    const out = text(wireRouter(src, "gin"));
    expect(delta(src, out)).toEqual({
      added: ["\tr.Use(pagerlessgin.Middleware()) // panics and per-route health to Pagerless"],
      removed: [],
    });
    expect(out.indexOf("pagerlessgin")).toBeGreaterThan(out.indexOf("handler.Recovery()"));
    expect(out.indexOf("pagerlessgin")).toBeLessThan(out.indexOf("cors("));
    expect(wireRouter(out, "gin")).toEqual({ text: out });
  });

  it("gin.Default (Recovery built in) or no recovery: right after the router is made", () => {
    const src = 'func main() {\n\tengine := gin.Default()\n\tengine.Use(gin.Logger())\n\tengine.GET("/", h)\n}\n';
    expect(text(wireRouter(src, "gin"))).toContain(
      "\tengine := gin.Default()\n\tengine.Use(pagerlessgin.Middleware()) // panics",
    );
    const field = 'func (s *Server) routes() {\n\ts.router = gin.New()\n\ts.router.GET("/", h)\n}\n';
    expect(text(wireRouter(field, "gin"))).toContain("\ts.router.Use(pagerlessgin.Middleware())");
  });

  it("Echo, Fiber, chi, gorilla/mux: each with its recovery", () => {
    expect(text(wireRouter('\te := echo.New()\n\te.Use(middleware.Recover())\n\te.GET("/", h)\n', "echo"))).toContain(
      "\te.Use(middleware.Recover())\n\te.Use(pagerlessecho.Middleware())",
    );
    expect(
      text(wireRouter('\tapp := fiber.New(fiber.Config{})\n\tapp.Use(recover.New())\n\tapp.Get("/", h)\n', "fiber")),
    ).toContain("\tapp.Use(recover.New())\n\tapp.Use(pagerlessfiber.Middleware())");
    expect(
      text(wireRouter('\tr := chi.NewRouter()\n\tr.Use(middleware.Recoverer)\n\tr.Get("/", h)\n', "chi")),
    ).toContain("\tr.Use(middleware.Recoverer)\n\tr.Use(pagerlesschi.Middleware)");
    expect(text(wireRouter('\tr := mux.NewRouter()\n\tr.HandleFunc("/", h)\n', "gorillamux"))).toContain(
      "\tr := mux.NewRouter()\n\tr.Use(pagerlessmux.Middleware)",
    );
  });

  it("not here → null; two routers in one file → a person decides; comments don't count", () => {
    expect(wireRouter("// r := gin.New() in the docs\nfunc x() {}\n", "gin")).toBeNull();
    expect(wireRouter("\ta := gin.New()\n\tb := gin.New()\n", "gin")).toMatchObject({
      manual: expect.stringMatching(/each gin router/),
    });
  });
});

describe("gRPC", () => {
  it("servers: our options first; empty, inline and multi-line calls; a spread asks a person", () => {
    expect(text(wireGrpcServer("\ts := grpc.NewServer()\n"))).toBe(
      "\ts := grpc.NewServer(pagerlessgrpc.ServerOptions()...)\n",
    );
    expect(text(wireGrpcServer("\ts := grpc.NewServer(grpc.MaxRecvMsgSize(1 << 20))\n"))).toBe(
      "\ts := grpc.NewServer(grpc.ChainUnaryInterceptor(pagerlessgrpc.UnaryServerInterceptor()), grpc.ChainStreamInterceptor(pagerlessgrpc.StreamServerInterceptor()), grpc.MaxRecvMsgSize(1 << 20))\n",
    );
    const multi = "\ts := grpc.NewServer(\n\t\tgrpc.Creds(creds),\n\t)\n";
    const out = text(wireGrpcServer(multi));
    expect(delta(multi, out)).toEqual({
      added: [
        "\t\tgrpc.ChainUnaryInterceptor(pagerlessgrpc.UnaryServerInterceptor()),",
        "\t\tgrpc.ChainStreamInterceptor(pagerlessgrpc.StreamServerInterceptor()),",
      ],
      removed: [],
    });
    expect(wireGrpcServer(out)).toEqual({ text: out });
    expect(wireGrpcServer("\ts := grpc.NewServer(opts...)\n")).toMatchObject({ manual: expect.any(String) });
  });

  it("clients: our interceptors last among the dial options", () => {
    expect(text(wireGrpcClients("\tconn, err := grpc.NewClient(addr, grpc.WithTransportCredentials(creds))\n"))).toBe(
      "\tconn, err := grpc.NewClient(addr, grpc.WithTransportCredentials(creds), grpc.WithChainUnaryInterceptor(pagerlessgrpc.UnaryClientInterceptor()), grpc.WithChainStreamInterceptor(pagerlessgrpc.StreamClientInterceptor()))\n",
    );
    const multi = "\tconn, err := grpc.NewClient(\n\t\taddr,\n\t\tgrpc.WithTransportCredentials(creds),\n\t)\n";
    expect(delta(multi, text(wireGrpcClients(multi))).removed).toEqual([]);
    expect(text(wireGrpcClients(multi))).toContain(
      "\t\tgrpc.WithTransportCredentials(creds),\n\t\tgrpc.WithChainUnaryInterceptor(pagerlessgrpc.UnaryClientInterceptor()),\n\t\tgrpc.WithChainStreamInterceptor(pagerlessgrpc.StreamClientInterceptor()),\n\t)",
    );
    expect(wireGrpcClients("\tgrpc.NewClient(addr, opts...)\n")).toMatchObject({ manual: expect.any(String) });
  });
});

describe("Temporal workers", () => {
  it("empty options, inline, multi-line (blank line keeps gofmt's alignment), or a variable", () => {
    expect(text(wireTemporalWorker('\tw := worker.New(c, "q", worker.Options{})\n', []))).toBe(
      '\tw := worker.New(c, "q", worker.Options{Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c)}})\n',
    );
    expect(text(wireTemporalWorker('\tw := worker.New(tc, "q", worker.Options{Identity: "a"})\n', ["agent-"]))).toBe(
      '\tw := worker.New(tc, "q", worker.Options{Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(tc, pagerlesstemporal.SkipSchedules("agent-"))}, Identity: "a"})\n',
    );
    const multi =
      '\tw := worker.New(c, "q", worker.Options{\n\t\tIdentity:          "a",\n\t\tWorkerStopTimeout: time.Minute,\n\t})\n';
    expect(text(wireTemporalWorker(multi, []))).toBe(
      '\tw := worker.New(c, "q", worker.Options{\n\t\tInterceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c)},\n\n\t\tIdentity:          "a",\n\t\tWorkerStopTimeout: time.Minute,\n\t})\n',
    );
    const v = '\topts := worker.Options{}\n\tw := worker.New(cl.c, "q", opts)\n';
    expect(text(wireTemporalWorker(v, []))).toContain(
      "opts := worker.Options{Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(cl.c)}}",
    );
  });

  it("an aliased package, options from a helper (no client there), an existing Interceptors slice", () => {
    const src = `package o

import (
	temporalworker "go.temporal.io/sdk/worker"
)

func NewWorker(c client.Client) temporalworker.Worker {
	return temporalworker.New(c, "q", workerOptions(time.Minute))
}

func workerOptions(t time.Duration) temporalworker.Options {
	return temporalworker.Options{
		WorkerStopTimeout: t,
	}
}
`;
    // Not without asking for helpers: the client can't be passed there.
    expect(wireTemporalWorker(src, [])).toMatchObject({ manual: expect.any(String) });
    expect(text(wireTemporalWorker(src, [], true))).toContain(
      "\treturn temporalworker.Options{\n\t\tInterceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(nil)},\n\n\t\tWorkerStopTimeout: t,",
    );
    expect(
      text(
        wireTemporalWorker(
          '\tw := worker.New(c, "q", worker.Options{Interceptors: []interceptor.WorkerInterceptor{tracing}})\n',
          [],
        ),
      ),
    ).toContain("Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c), tracing}");
  });

  it("clients: into client.Dial's options, learning schedules from CreateSchedule", () => {
    const src =
      'package o\n\nimport "go.temporal.io/sdk/client"\n\nfunc Dial() (client.Client, error) {\n\treturn client.Dial(client.Options{\n\t\tHostPort: addr,\n\t})\n}\n';
    const out = text(wireTemporalClient(src, ["agent-"]));
    expect(delta(src, out)).toEqual({
      added: [
        '\t\tInterceptors: []interceptor.ClientInterceptor{pagerlesstemporal.New(nil, pagerlesstemporal.SkipSchedules("agent-"))},',
      ],
      removed: [],
    });
    expect(wireTemporalClient(out, [])).toEqual({ text: out });
    expect(
      wireTemporalClient(
        'package o\n\nimport "go.temporal.io/sdk/client"\n\nvar o = client.Options{}\nfunc f() { client.Dial(o) }\n',
        [],
      ),
    ).toMatchObject({
      manual: expect.any(String),
    });
    expect(wireTemporalClient("package o\n\nfunc f() {}\n", [])).toBeNull();
  });

  it("asks a person when it can't be sure; leaves a wired worker alone", () => {
    expect(wireTemporalWorker('\tw := worker.New(c, "q", worker.Options{Interceptors: mine})\n', [])).toMatchObject({
      manual: expect.any(String),
    });
    expect(wireTemporalWorker('\tw := worker.New(c, "q", buildOptions())\n', [])).toMatchObject({
      manual: expect.any(String),
    });
    const done =
      '\tw := worker.New(c, "q", worker.Options{Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c)}})\n';
    expect(wireTemporalWorker(done, [])).toEqual({ text: done });
    expect(wireTemporalWorker("func main() {}\n", [])).toBeNull();
  });
});

it("slog: wraps the app's own default logger right after it is set, once", () => {
  const src = "\tslog.SetDefault(slog.New(slog.NewJSONHandler(\n\t\tos.Stdout, nil)))\n\trun()\n";
  const out = text(wireSlog(src));
  expect(out).toBe(
    "\tslog.SetDefault(slog.New(slog.NewJSONHandler(\n\t\tos.Stdout, nil)))\n\tslog.SetDefault(slog.New(pagerless.SlogHandler(slog.Default().Handler()))) // Error logs to Pagerless too\n\trun()\n",
  );
  expect(wireSlog(out)).toEqual({ text: out });
  // Never Go's built-in default handler: no SetDefault, no wiring.
  expect(wireSlog('\tslog.Info("hi")\n')).toBeNull();
});

describe("reading Go", () => {
  it("comments are blanked, strings kept, offsets unchanged", () => {
    const src = 'a := "// not a comment" // a comment\n/* block\n */b';
    const code = goCode(src);
    expect(code.length).toBe(src.length);
    expect(code).toContain('"// not a comment"');
    expect(code).not.toContain("a comment\n");
    expect(code.split("\n").length).toBe(3);
  });

  it("package names: alias, last element, the one before /vN; none for _ or not imported", () => {
    const src =
      'import (\n\ttemporalworker "go.temporal.io/sdk/worker"\n\t"github.com/go-chi/chi/v5"\n\t_ "github.com/lib/pq"\n)\n';
    expect(goPkgName(src, "go.temporal.io/sdk/worker")).toBe("temporalworker");
    expect(goPkgName(src, "github.com/go-chi/chi/v5")).toBe("chi");
    expect(goPkgName(src, "github.com/lib/pq")).toBeNull();
    expect(goPkgName(src, "google.golang.org/grpc")).toBeNull();
  });

  it("go.mod requires, single and in blocks", () => {
    expect([
      ...goRequires(
        "module x\n\nrequire github.com/a/b v1.0.0\n\nrequire (\n\tgithub.com/c/d v1.2.3 // indirect\n\tgo.temporal.io/sdk v1.31.0\n)\n",
      ),
    ]).toEqual(["github.com/a/b", "github.com/c/d", "go.temporal.io/sdk"]);
  });

  it("goEvery: intervals as written", () => {
    expect(goEvery("30 * time.Minute")).toBe("every 30 minutes");
    expect(goEvery("time.Hour")).toBe("every 1 hour");
    expect(goEvery("7 * 24 * time.Hour")).toBe("every 168 hours");
    expect(goEvery("time.Hour * 6")).toBe("every 6 hours");
    expect(goEvery("cfg.Every")).toBeNull();
  });

  it("a unit's frameworks come from its own packages and the module packages they import", () => {
    const repo = memoryRepo({
      "go.mod":
        "module example.com/app\n\nrequire (\n\tgithub.com/go-chi/chi/v5 v5.0.12\n\tgoogle.golang.org/grpc v1.64.0\n\tgo.temporal.io/sdk v1.31.0\n)\n",
      "cmd/api/main.go": 'package main\n\nimport "example.com/app/internal/server"\n\nfunc main() { server.Run() }\n',
      "internal/server/server.go":
        'package server\n\nimport (\n\t"github.com/go-chi/chi/v5"\n\t"google.golang.org/grpc"\n\t"go.temporal.io/sdk/client"\n)\n\nfunc Run() { _ = chi.NewRouter(); _, _ = grpc.NewClient("x"); _ = client.Options{} }\n',
      "internal/unused/u.go": 'package unused\n\nimport "github.com/gin-gonic/gin"\n\nvar _ = gin.New\n',
    });
    const g = goUnit(repo, "cmd/api");
    expect(g.files).toEqual(["cmd/api/main.go", "internal/server/server.go"]);
    // A Temporal client without a worker has nothing to intercept; gin isn't imported by this unit.
    expect(g.adapters).toEqual(["chi", "grpc"]);
    expect(g.framework).toBe("chi");
  });
});

describe("Temporal schedules in code", () => {
  it("literal and const IDs, spec tables across files, runtime IDs as prefixes", () => {
    const repo = memoryRepo({
      "go.mod": "module example.com/w\n",
      "ids.go":
        'package w\n\nconst (\n\tIDSweep = "sweep" // nightly\n\tIDAudit string = "audit"\n)\n\nconst AuditEvery = 2 * time.Hour\n',
      "table.go": `package w

type Spec struct {
\tID    string
\tEvery time.Duration
}

func specs(fresh time.Duration) []Spec {
\treturn []Spec{
\t\t{ID: IDSweep, Every: fresh},
\t\t{ID: IDAudit, Every: AuditEvery},
\t\t{
\t\t\tID:    "rollup",
\t\t\tEvery: 15 * time.Minute,
\t\t},
\t}
}

func ensure(c client.Client, ss []Spec) {
\tfor _, s := range ss {
\t\tspec := client.ScheduleSpec{Intervals: []client.ScheduleIntervalSpec{{Every: s.Every}}}
\t\t_, _ = c.ScheduleClient().Create(ctx, client.ScheduleOptions{ID: s.ID, Spec: spec})
\t}
\t_, _ = c.ScheduleClient().Create(ctx, client.ScheduleOptions{
\t\tID:   "nightly",
\t\tSpec: client.ScheduleSpec{CronExpressions: []string{"0 3 * * *"}},
\t\tAction: &client.ScheduleWorkflowAction{ID: "wf-nightly"},
\t})
\t_, _ = c.ScheduleClient().Create(ctx, client.ScheduleOptions{ID: fmt.Sprintf("tenant-%s", t)})
}
`,
    });
    const t = temporalSchedules(repo);
    expect(t.schedules.map((s) => [s.id, s.schedule])).toEqual([
      ["nightly", "0 3 * * *"],
      ["sweep", "on a schedule"],
      ["audit", "every 2 hours"],
      ["rollup", "every 15 minutes"],
    ]);
    expect(t.dynamic).toEqual(["tenant-"]);
  });

  it("only tables of a type the schedule code names; elements may start with a comment", () => {
    const repo = memoryRepo({
      "go.mod": "module example.com/w\n",
      "sched.go": `package w

type Spec struct {
\tID string
}

var specs = []Spec{
\t{
\t\t// nightly: it's the {big} one, see the runbook
\t\tID: "nightly",
\t},
}

func ensure(c client.Client, ss []Spec) {
\tfor _, s := range ss {
\t\t_, _ = c.ScheduleClient().Create(ctx, client.ScheduleOptions{ID: s.ID})
\t}
}
`,
      "eval.go": 'package w\n\ntype Case struct {\n\tID string\n}\n\nvar cases = []Case{{ID: "correct_exact"}}\n',
    });
    expect(temporalSchedules(repo).schedules.map((s) => s.id)).toEqual(["nightly"]);
  });

  it("a runtime prefix that a fixed schedule starts with is dropped (it would hide that schedule)", () => {
    const repo = memoryRepo({
      "go.mod": "module example.com/w\n",
      "s.go":
        'package w\n\nfunc f() {\n\tc.ScheduleClient().Create(ctx, client.ScheduleOptions{ID: "shop-nightly"})\n\tc.ScheduleClient().Create(ctx, client.ScheduleOptions{ID: "shop-" + id})\n}\n',
    });
    expect(temporalSchedules(repo)).toEqual({
      schedules: [{ id: "shop-nightly", schedule: "on a schedule", file: "s.go" }],
      dynamic: [],
    });
  });
});
