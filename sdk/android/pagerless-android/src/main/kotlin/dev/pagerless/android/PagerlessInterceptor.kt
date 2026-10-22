package dev.pagerless.android

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/**
 * OkHttp interceptor that adds an HTTP breadcrumb per request: method, path (no host, query or
 * credentials), status and duration. Errors that follow show the requests that led up to them.
 *
 * ```kotlin
 * OkHttpClient.Builder().addInterceptor(PagerlessInterceptor()).build()
 * ```
 */
class PagerlessInterceptor @JvmOverloads constructor(
    private val nanoTime: () -> Long = System::nanoTime,
) : Interceptor {
    @Throws(IOException::class)
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val start = nanoTime()
        val path = request.url.encodedPath
        try {
            val response = chain.proceed(request)
            Pagerless.httpBreadcrumb(request.method, path, response.code, (nanoTime() - start) / 1_000_000)
            return response
        } catch (e: IOException) {
            Pagerless.httpBreadcrumb(request.method, path, null, (nanoTime() - start) / 1_000_000)
            throw e
        }
    }
}
