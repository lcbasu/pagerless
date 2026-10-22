package orchestration

import (
	"time"

	"go.temporal.io/sdk/client"
	temporalworker "go.temporal.io/sdk/worker"
	"go.temporal.io/sdk/workflow"
)

const maxConcurrentActivities = 20

// NewWorker builds the worker with every workflow registered.
func NewWorker(c client.Client, taskQueue string, stopTimeout time.Duration) temporalworker.Worker {
	w := temporalworker.New(c, taskQueue, workerOptions(stopTimeout))
	w.RegisterWorkflowWithOptions(Sweep, workflow.RegisterOptions{Name: "SamplingSweep"})
	return w
}

// workerOptions is split out so tests build the worker the same way.
func workerOptions(stopTimeout time.Duration) temporalworker.Options {
	return temporalworker.Options{
		WorkerStopTimeout:                  stopTimeout,
		MaxConcurrentActivityExecutionSize: maxConcurrentActivities,
	}
}
