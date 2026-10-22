package schedules

import (
	"context"
	"time"

	"go.temporal.io/sdk/client"
)

// Ensure creates the worker's recurring workflows.
func Ensure(c client.Client) {
	ctx := context.Background()
	_, _ = c.ScheduleClient().Create(ctx, client.ScheduleOptions{
		ID: "reconcile-payouts",
		Spec: client.ScheduleSpec{
			CronExpressions: []string{"0 */6 * * *"},
		},
	})
	_, _ = c.ScheduleClient().Create(ctx, client.ScheduleOptions{
		ID: "expire-drafts",
		Spec: client.ScheduleSpec{
			Intervals: []client.ScheduleIntervalSpec{{Every: 30 * time.Minute}},
		},
	})
}
