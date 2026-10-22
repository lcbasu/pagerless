package dev.pagerless.android

import android.content.ContentProvider
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri

/**
 * Starts Pagerless before `Application.onCreate` when the app's manifest has
 *
 * ```xml
 * <meta-data android:name="dev.pagerless.KEY" android:value="pl_pub_..." />
 * ```
 *
 * inside `<application>`. Without it this does nothing, and `Pagerless.start(...)` is the way in.
 */
class PagerlessInitProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        val ctx = context ?: return true
        try {
            @Suppress("DEPRECATION")
            val info = ctx.packageManager.getApplicationInfo(ctx.packageName, PackageManager.GET_META_DATA)
            val key = info.metaData?.getString(META_KEY)
            if (!key.isNullOrBlank()) Pagerless.start(ctx, key)
        } catch (_: Throwable) {
        }
        return true
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    internal companion object {
        const val META_KEY = "dev.pagerless.KEY"
    }
}
