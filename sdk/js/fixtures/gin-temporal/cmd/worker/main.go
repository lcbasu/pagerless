package main

import (
	"context"
	"log"
	"log/slog"
	"os"
	"time"

	"github.com/acme/shopapi/internal/orchestration"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/worker"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	c, err := client.Dial(client.Options{HostPort: os.Getenv("TEMPORAL_ADDRESS")})
	if err != nil {
		log.Fatalln("unable to create Temporal client", err)
	}
	defer c.Close()

	ctx := context.Background()
	specs := orchestration.SystemSchedules(24*time.Hour, 6*time.Hour)
	if err := orchestration.EnsureSystemSchedules(ctx, c, "shop", specs); err != nil {
		slog.Error("schedules not installed", "err", err)
	}

	w := worker.New(c, "shop", worker.Options{
		MaxConcurrentActivityExecutionSize: 20,
		WorkerStopTimeout:                  30 * time.Second,
	})
	orchestration.Register(w)
	if err := w.Run(worker.InterruptCh()); err != nil {
		log.Fatalln("worker stopped", err)
	}
}
