package orchestration

import "time"

// The ad campaign sync came later, in its own file.
const (
	ScheduleIDAdCampaignSync = "shop-ad-campaign-sync"
	AdSyncInterval           = 6 * time.Hour
)

func adSyncSpec() ScheduleSpec {
	return ScheduleSpec{ID: ScheduleIDAdCampaignSync, WorkflowType: "AdCampaignSync", Interval: AdSyncInterval}
}
