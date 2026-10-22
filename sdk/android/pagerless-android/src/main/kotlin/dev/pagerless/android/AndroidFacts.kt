package dev.pagerless.android

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build

/** What the SDK says about the app and the device. No identifiers: no ANDROID_ID, no ad id, no user. */
internal data class AndroidFacts(
    val packageName: String,
    val versionName: String?,
    val versionCode: Long?,
    val debuggable: Boolean,
) {
    val release: String?
        get() = when {
            versionName.isNullOrEmpty() -> versionCode?.toString()
            versionCode == null -> versionName
            else -> "$versionName+$versionCode"
        }

    fun tags(osVersion: String?, model: String?, manufacturer: String?): Map<String, String> {
        val t = LinkedHashMap<String, String>()
        t["os"] = "Android"
        if (!osVersion.isNullOrBlank()) t["os.version"] = osVersion
        if (!model.isNullOrBlank()) t["device.model"] = model
        if (!manufacturer.isNullOrBlank()) t["device.manufacturer"] = manufacturer
        if (!versionName.isNullOrEmpty()) t["app.version"] = versionName
        versionCode?.let { t["app.build"] = it.toString() }
        return t
    }

    fun deviceTags(): Map<String, String> = tags(Build.VERSION.RELEASE, Build.MODEL, Build.MANUFACTURER)

    companion object {
        @Suppress("DEPRECATION")
        fun read(context: Context): AndroidFacts {
            val name = context.packageName
            val debuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
            return try {
                val info = context.packageManager.getPackageInfo(name, 0)
                val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
                AndroidFacts(name, info.versionName, code, debuggable)
            } catch (_: Exception) {
                AndroidFacts(name, null, null, debuggable)
            }
        }
    }
}
