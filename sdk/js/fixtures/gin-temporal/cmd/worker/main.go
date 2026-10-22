package main

import (
	"context"
	"log"
	"log/slog"
	"os"
	"time"

	"github.com/acme/shopapi/internal/orchestration"
	temporalworker "go.temporal.io/sdk/worker"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	c, err := orchestration.Dial(os.Getenv("TEMPORAL_ADDRESS"))
	if err != nil {
		log.Fatalln("unable to create Temporal client", err)
	}
	defer c.Close()

	ctx := context.Background()
	specs := orchestration.SystemSchedules(24*time.Hour, 6*time.Hour)
	if err := orchestration.EnsureSystemSchedules(ctx, c, "shop", specs); err != nil {
		slog.Error("schedules not installed", "err", err)
	}

	w := orchestration.NewWorker(c, "shop", 30*time.Second)
	if err := w.Run(temporalworker.InterruptCh()); err != nil {
		log.Fatalln("worker stopped", err)
	}
}
