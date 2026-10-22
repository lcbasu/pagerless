package main

import (
	"log"

	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/worker"
)

func main() {
	c, err := client.Dial(client.Options{})
	if err != nil {
		log.Fatalln("unable to create Temporal client", err)
	}
	defer c.Close()
	_, _ = c.ScheduleClient().Create(nil, client.ScheduleOptions{
		ID:   "nightly-digest",
		Spec: client.ScheduleSpec{CronExpressions: []string{"0 6 * * *"}},
	})
	w := worker.New(c, "proofs", worker.Options{})
	if err := w.Run(worker.InterruptCh()); err != nil {
		log.Fatalln("worker stopped", err)
	}
}
