package dev.pagerless.android

import android.app.Activity
import android.app.Application
import android.os.Bundle
import dev.pagerless.core.Client

/**
 * Screens from activities (the class's simple name), and "the app went to the background" when
 * the last started activity stops. Main thread only, like every lifecycle callback.
 */
internal class ActivityTracker(
    private val client: Client,
    private val trackScreens: Boolean,
    private val onBackground: () -> Unit,
) : Application.ActivityLifecycleCallbacks {
    private var started = 0

    override fun onActivityStarted(activity: Activity) {
        started++
    }

    override fun onActivityResumed(activity: Activity) {
        if (trackScreens) client.setScreen(screenName(activity))
    }

    override fun onActivityStopped(activity: Activity) {
        started = maxOf(0, started - 1)
        if (started == 0 && !activity.isChangingConfigurations) onBackground()
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit

    companion object {
        fun screenName(activity: Activity): String = activity.javaClass.simpleName.ifEmpty { activity.javaClass.name }
    }
}
