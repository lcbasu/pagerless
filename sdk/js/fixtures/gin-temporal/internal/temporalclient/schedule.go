// Package temporalclient lets the API create one schedule per agent a customer sets up.
package temporalclient

import (
	"context"

	"go.temporal.io/sdk/client"
)

var c client.Client

// scheduleID is the agent's schedule: created and deleted as customers change their agents.
func scheduleID(agentID string) string { return "agent-scheduled-run-" + agentID }

// UpsertSchedule creates the agent's schedule.
func UpsertSchedule(ctx context.Context, agentID, cronExpr string) error {
	id := scheduleID(agentID)
	_, err := c.ScheduleClient().Create(ctx, client.ScheduleOptions{
		ID:   id,
		Spec: client.ScheduleSpec{CronExpressions: []string{cronExpr}},
		Action: &client.ScheduleWorkflowAction{
			ID:        "agent-scheduled-run-" + agentID,
			Workflow:  "AgentRun",
			TaskQueue: "shop",
		},
	})
	return err
}
