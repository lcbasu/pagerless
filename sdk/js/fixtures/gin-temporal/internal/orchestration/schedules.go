package orchestration

import (
	"context"
	"errors"
	"time"

	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/worker"
	"go.temporal.io/sdk/workflow"
)

// Fixed cadences (the rest come from the environment).
const (
	StabilityCheckInterval = 24 * time.Hour
	CalibrationInterval    = 12 * time.Hour
)

// ScheduleSpec is one system schedule.
type ScheduleSpec struct {
	ID           string
	WorkflowType string
	Interval     time.Duration
	Offset       time.Duration
}

// SystemSchedules lists the worker's recurring workflows.
func SystemSchedules(sweepInterval, freshnessInterval time.Duration) []ScheduleSpec {
	specs := []ScheduleSpec{
		{
			ID:           ScheduleIDSamplingSweep,
			WorkflowType: "SamplingSweep",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDReportScheduleSweep,
			WorkflowType: "ReportScheduleSweep",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDFreshnessSweep,
			WorkflowType: "FreshnessSweep",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDKbResyncSweep,
			WorkflowType: "KbResyncSweep",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDStabilityCheck,
			WorkflowType: "StabilityCheck",
			Interval:     StabilityCheckInterval,
		},
		{
			ID:           ScheduleIDDatabaseBackup,
			WorkflowType: "DatabaseBackup",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDEngineModelCalibration,
			WorkflowType: "EngineModelCalibration",
			Interval:     CalibrationInterval,
		},
		{
			ID:           ScheduleIDConversionSync,
			WorkflowType: "ConversionSync",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDListicleDiscoverySweep,
			WorkflowType: "ListicleDiscoverySweep",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDReviewSiteSweep,
			WorkflowType: "ReviewSiteSweep",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDByokMonthlyCapReset,
			WorkflowType: "ByokMonthlyCapReset",
			Interval:     time.Hour,
		},
		{
			ID:           ScheduleIDMarginAlarm,
			WorkflowType: "MarginAlarm",
			Interval:     30 * time.Minute,
		},
		{
			ID:           ScheduleIDPopulationCurve,
			WorkflowType: "PopulationCurve",
			Interval:     7 * 24 * time.Hour,
		},
		{
			ID:           ScheduleIDMentionAudit,
			WorkflowType: "MentionAudit",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDSamplingGapAudit,
			WorkflowType: "SamplingGapAudit",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDPlanEndingSweep,
			WorkflowType: "PlanEndingSweep",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDOpportunityFeedSweep,
			WorkflowType: "OpportunityFeedSweep",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDCrawlerTrafficSweep,
			WorkflowType: "CrawlerTrafficSweep",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDEngineSearchDemand,
			WorkflowType: "EngineSearchDemand",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDSearchFlagSweep,
			WorkflowType: "SearchFlagSweep",
			Interval:     freshnessInterval,
		},
		{
			ID:           ScheduleIDEntityGraphSweep,
			WorkflowType: "EntityGraphSweep",
			Interval:     sweepInterval,
		},
		{
			ID:           ScheduleIDMentionRescanSweep,
			WorkflowType: "MentionRescanSweep",
			Interval:     freshnessInterval,
		},
	}
	specs = append(specs, adSyncSpec())
	return specs
}

// EnsureSystemSchedules creates every schedule (already-existing ones are left alone).
func EnsureSystemSchedules(ctx context.Context, c client.Client, taskQueue string, specs []ScheduleSpec) error {
	sc := c.ScheduleClient()
	var errs []error
	for _, spec := range specs {
		scheduleSpec := client.ScheduleSpec{
			Intervals: []client.ScheduleIntervalSpec{{Every: spec.Interval, Offset: spec.Offset}},
		}
		_, err := sc.Create(ctx, client.ScheduleOptions{
			ID:   spec.ID,
			Spec: scheduleSpec,
			Action: &client.ScheduleWorkflowAction{
				ID:        spec.ID,
				Workflow:  spec.WorkflowType,
				TaskQueue: taskQueue,
			},
		})
		errs = append(errs, err)
	}
	// The nightly report predates the table.
	_, err := sc.Create(ctx, client.ScheduleOptions{
		ID:   "shop-nightly-report",
		Spec: client.ScheduleSpec{CronExpressions: []string{"0 3 * * *"}},
		Action: &client.ScheduleWorkflowAction{
			ID:        "shop-nightly-report",
			Workflow:  "NightlyReport",
			TaskQueue: taskQueue,
		},
	})
	return errors.Join(append(errs, err)...)
}

// Register adds the workflows to the worker.
func Register(w worker.Worker) {
	w.RegisterWorkflowWithOptions(Sweep, workflow.RegisterOptions{Name: "SamplingSweep"})
}

// Sweep is a placeholder sweep workflow.
func Sweep(ctx workflow.Context) error { return workflow.Sleep(ctx, time.Second) }
