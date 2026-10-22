package orchestration

// Schedule IDs. Each is also the prefix of its workflow IDs.
const (
	ScheduleIDSamplingSweep          = "shop-sampling-sweep"
	ScheduleIDReportScheduleSweep    = "shop-report-schedule-sweep"
	ScheduleIDFreshnessSweep         = "shop-freshness-sweep"
	ScheduleIDKbResyncSweep          = "shop-kb-resync-sweep"
	ScheduleIDStabilityCheck         = "shop-stability-check"
	ScheduleIDDatabaseBackup         = "shop-database-backup"
	ScheduleIDEngineModelCalibration = "shop-engine-model-calibration"
	ScheduleIDConversionSync         = "shop-conversion-sync"
	ScheduleIDListicleDiscoverySweep = "shop-listicle-discovery-sweep"
	ScheduleIDReviewSiteSweep        = "shop-review-site-sweep"
	ScheduleIDByokMonthlyCapReset    = "shop-byok-monthly-cap-reset"
	ScheduleIDMarginAlarm            = "shop-margin-alarm"
	ScheduleIDPopulationCurve        = "shop-population-curve"
	ScheduleIDMentionAudit           = "shop-mention-audit"
	ScheduleIDSamplingGapAudit       = "shop-sampling-gap-audit"
	ScheduleIDPlanEndingSweep        = "shop-plan-ending-sweep"
	ScheduleIDOpportunityFeedSweep   = "shop-opportunity-feed-sweep"
	ScheduleIDCrawlerTrafficSweep    = "shop-crawler-traffic-sweep"
	ScheduleIDEngineSearchDemand     = "shop-engine-search-demand"
	ScheduleIDSearchFlagSweep        = "shop-search-flag-sweep"
	ScheduleIDEntityGraphSweep       = "shop-entity-graph-sweep"
	ScheduleIDMentionRescanSweep     = "shop-mention-rescan-sweep"
)
