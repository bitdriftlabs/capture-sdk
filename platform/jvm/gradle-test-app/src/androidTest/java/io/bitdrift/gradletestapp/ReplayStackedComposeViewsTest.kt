// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.gradletestapp

import android.content.Intent
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.FragmentContainerView
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

private const val CAPTURE_TIMEOUT_SECONDS = 10L

/**
 * An activity that keeps a full-screen ComposeView above its fragments, to show toasts over any of
 * them. It draws nothing until there is a toast, so it must not hide the screen below it.
 */
class ReplayStackedComposeViewsTest {
    class ScreenFragment : Fragment() {
        override fun onCreateView(
            inflater: LayoutInflater,
            container: ViewGroup?,
            savedInstanceState: Bundle?,
        ): View =
            ComposeView(requireContext()).apply {
                setContent {
                    Surface(Modifier.fillMaxSize()) {
                        Column {
                            Text("Screen")
                            Button(onClick = {}) { Text("Continue") }
                        }
                    }
                }
            }
    }

    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    /** Captures the screen with [toastHost] above it, or with nothing above it when null. */
    private fun capture(toastHost: (@Composable () -> Unit)?): List<ReplayRect> {
        val replay = AtomicReference<Pair<List<ReplayRect>, ReplayCaptureMetrics>?>(null)
        val latch = CountDownLatch(1)
        val replayClient = TestUtils.createReplayPreviewClient(replay, latch, instrumentation.targetContext)
        val intent =
            Intent().setClassName(instrumentation.targetContext, "androidx.fragment.app.testing.EmptyFragmentActivity")

        ActivityScenario.launch<FragmentActivity>(intent).use { scenario ->
            scenario.onActivity { activity ->
                val fragments = FragmentContainerView(activity).apply { id = View.generateViewId() }
                val root = FrameLayout(activity).apply { addView(fragments) }
                toastHost?.let { content ->
                    root.addView(ComposeView(activity).apply { setContent { content() } })
                }
                activity.setContentView(root)
                activity.supportFragmentManager
                    .beginTransaction()
                    .add(fragments.id, ScreenFragment())
                    .commitNow()
            }
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync { replayClient.captureScreen() }
            check(latch.await(CAPTURE_TIMEOUT_SECONDS, TimeUnit.SECONDS)) { "no replay capture emitted" }
        }
        return replay.get()!!.first
    }

    @Test
    fun anEmptyToastHostAddsNothingToTheFrame() {
        val withoutHost = capture(toastHost = null)
        assertThat(withoutHost.map { it.type }).contains(ReplayType.Button)

        assertThat(capture { Box(Modifier.fillMaxSize()) }).isEqualTo(withoutHost)
    }

    @Test
    fun aTestTagDoesNotMakeAnEmptyToastHostOpaque() {
        val withoutHost = capture(toastHost = null)

        val withHost = capture { Box(Modifier.fillMaxSize().testTag("toasts")) }

        val host = withHost - withoutHost.toSet()
        assertThat(host.map { it.type }).containsExactly(ReplayType.TransparentView)
        assertThat(withHost - host.toSet()).isEqualTo(withoutHost)
    }

    @Test
    fun aContainerWithABackgroundIsOpaque() {
        val withoutHost = capture(toastHost = null)

        val withContainer =
            capture {
                Box(Modifier.fillMaxSize()) {
                    Box(Modifier.size(50.dp).background(Color.Red).testTag("container"))
                }
            }

        assertThat((withContainer - withoutHost.toSet()).map { it.type }).containsExactly(ReplayType.View)
    }

    @Test
    fun aToastAddsOnlyItselfToTheFrame() {
        val withoutHost = capture(toastHost = null)

        val withToast =
            capture {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                    Surface { Text("Saved") }
                }
            }

        val toast = withToast - withoutHost.toSet()
        assertThat(toast.map { it.type }).containsExactly(ReplayType.View, ReplayType.Label).inOrder()
        assertThat(withToast - toast.toSet()).isEqualTo(withoutHost)
        assertThat(toast.first().height).isLessThan(withoutHost.first().height / 2)
    }
}
