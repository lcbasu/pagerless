package dev.pagerless.compose

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import dev.pagerless.android.Pagerless

/**
 * Marks the screen the person is on, for errors and breadcrumbs. Call it at the top of each
 * screen composable:
 *
 * ```kotlin
 * @Composable fun CheckoutScreen() {
 *     PagerlessScreen("Checkout")
 *     ...
 * }
 * ```
 */
@Composable
fun PagerlessScreen(name: String) {
    LaunchedEffect(name) { Pagerless.setScreen(name) }
}
