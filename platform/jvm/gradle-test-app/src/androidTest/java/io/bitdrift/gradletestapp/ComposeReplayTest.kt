// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.gradletestapp

import android.os.Build
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.ClickableText
import androidx.compose.material.Button
import androidx.compose.material.Checkbox
import androidx.compose.material.Icon
import androidx.compose.material.IconButton
import androidx.compose.material.Text
import androidx.compose.material.TextButton
import androidx.compose.material.TextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayPreviewClient
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.compose.CaptureModifier.captureIgnore
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.gradletestapp.ReplayDeviceProfile.Companion.contentTop
import io.bitdrift.gradletestapp.TestUtils.assertThatTextRects
import org.junit.Assume
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

fun ComposeContentTestRule.setContentWithExplicitRoot(content: @Composable () -> Unit) {
    setContent {
        Box {
            content()
        }
    }
}

// These tests run via github actions using a Nexus 6 on API 23 and API 35, which has a screen size of 1440 x 2560
// emulator -avd Nexus_6_API_23 \
// -no-window -accel on -gpu swiftshader_indirect -noaudio -no-boot-anim -camera-back none
class ComposeReplayTest {
    @get:Rule
    val composeRule = createComposeRule()
    private lateinit var replayClient: ReplayPreviewClient
    private val replay: AtomicReference<Pair<List<ReplayRect>, ReplayCaptureMetrics>?> = AtomicReference(null)
    private lateinit var latch: CountDownLatch

    /** Top of the centered 200px tall dialog content, whose window spans the whole screen from API 35. */
    private val dialogChildTop = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) 1180 else 1138

    @Before
    fun setUp() {
        latch = CountDownLatch(1)
        // We defer to ReplayPreviewClient to manage the screen capture logic
        replayClient = TestUtils.createReplayPreviewClient(replay, latch, InstrumentationRegistry.getInstrumentation().targetContext)
    }

    /** Skips rather than fails on hardware the pixel rects below were not calibrated for. */
    private fun assumeReferenceGeometry() {
        val profile = ReplayDeviceProfile.current()
        Assume.assumeTrue(
            "geometry expectations are calibrated for ${ReplayDeviceProfile.NEXUS_6.label}; " +
                "running on ${profile.label}",
            profile.hasReferenceGeometry,
        )
    }

    private fun verifyReplayScreen(viewCount: Int = 3): List<ReplayRect> {
        replayClient.captureScreen()

        // If we do an unconditional wait on the latch we may end up preventing the replay invocation
        // to run on the main thread, which ends up deadlocking the tests.
        while (composeRule.runOnIdle {
                !latch.await(1000, TimeUnit.MILLISECONDS)
            }
        ) {
            continue
        }

        val (screen, metrics) = replay.get()!!

        assertThat(metrics.errorViewCount).isEqualTo(0)
        assertThat(metrics.exceptionCausingViewCount).isEqualTo(0)
        // Mostly ignoring view count since it's not a good indicator of anything
        // We add 1 since the screen view is not included in this counter.
//        assertThat(screen.size).isEqualTo(viewCount)
        assertThat(screen.size).isGreaterThan(1)

        // The first rect is always the display bounds.
        val bounds = ReplayDeviceProfile.deviceBounds()
        assertThat(screen[0])
            .isEqualTo(ReplayRect(ReplayType.View, bounds.left, bounds.top, bounds.width(), bounds.height()))

        return screen
    }

    // TODO(murki): Add test to validate we traverse the tree using 'preorder'

    @Test
    fun capturesSizeOfInnerView() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(30.toDp(), 40.toDp())
                }
            Box(modifier = Modifier.testTag("inner").size(width, height))
        }

        assertThat(verifyReplayScreen(viewCount = 7)).contains(
            ReplayRect(
                ReplayType.TransparentView,
                0,
                contentTop,
                30,
                40,
            ),
        )
    }

    @Test
    fun zeroSizedViewsAreIgnored() {
        composeRule.setContentWithExplicitRoot {
            Box(Modifier)
        }

        verifyReplayScreen(viewCount = 4).forEach {
            assertThat(it.height).isGreaterThan(0)
            assertThat(it.width).isGreaterThan(0)
        }
    }

    @Test
    fun basicText() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.fillMaxWidth()) {
                BasicText("Baguette Avec Fromage")
                BasicText("short")
            }
        }

        val capture = verifyReplayScreen(viewCount = 7)
        // different widths reflect text length
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 0, contentTop, 521, 57))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 0, contentTop + 57, 114, 57))
    }

    @Test
    fun basicTextWithEmptyString() {
        composeRule.setContentWithExplicitRoot {
            BasicText("")
        }

        // No additional views are captured.
        verifyReplayScreen(viewCount = 4)
    }

    @Test
    fun text() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.fillMaxWidth()) {
                Text("Baguette Avec Fromage")
                Text("short")
            }
        }

        val capture = verifyReplayScreen(viewCount = 8)
        // different widths reflect text length
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 0, contentTop, 521, 57))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 0, contentTop + 57, 114, 57))
    }

    @Test
    fun clickableText() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            ClickableText(text = AnnotatedString("Baguette Avec Fromage"), onClick = {})
        }

        assertThatTextRects(verifyReplayScreen(viewCount = 8)).contains(
            ReplayRect(
                ReplayType.Label,
                0,
                contentTop,
                521,
                57,
            ),
        )
    }

    @Test
    fun textField() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.wrapContentWidth()) {
                TextField("", onValueChange = {}, label = {}, modifier = Modifier.wrapContentWidth())
                TextField("Baguette Avec Fromage", onValueChange = {}, modifier = Modifier.wrapContentWidth())
            }
        }

        val capture = verifyReplayScreen(viewCount = 9)
        // TODO(snowp): We currently aren't able to reflect the true text size within the text field.
        assertThat(capture).contains(ReplayRect(ReplayType.TextInput, 0, contentTop, 980, 196))
        assertThat(capture).contains(ReplayRect(ReplayType.TextInput, 0, contentTop + 196, 980, 196))
    }

    @Test
    fun checkbox() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.wrapContentWidth()) {
                Checkbox(checked = false, onCheckedChange = {})
                Checkbox(checked = true, onCheckedChange = {})
            }
        }

        val capture = verifyReplayScreen(viewCount = 7)
        assertThat(capture).contains(ReplayRect(ReplayType.SwitchOff, 42, contentTop + 42, 84, 84))
        assertThat(capture).contains(ReplayRect(ReplayType.SwitchOn, 42, contentTop + 210, 84, 84))
    }

    @Test
    fun icon() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Content Description")
        }

        assertThat(verifyReplayScreen(viewCount = 9)).contains(
            ReplayRect(
                ReplayType.Image,
                0,
                contentTop,
                84,
                84,
            ),
        )
    }

    @Test
    fun image() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Image(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Content Description")
        }

        assertThat(verifyReplayScreen(viewCount = 8)).contains(
            ReplayRect(
                ReplayType.Image,
                0,
                contentTop,
                84,
                84,
            ),
        )
    }

    @Test
    fun button() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Button(onClick = {}) {
                Icon(imageVector = Icons.Filled.ArrowBack, contentDescription = "Content Description")
            }
        }

        assertThat(verifyReplayScreen(viewCount = 13)).contains(
            ReplayRect(
                ReplayType.Button,
                0,
                contentTop + 14,
                224,
                140,
            ),
        )
    }

    @Test
    fun iconButton() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            IconButton(onClick = {}) {
                Icon(imageVector = Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Content Description")
            }
        }

        assertThat(verifyReplayScreen(viewCount = 11)).contains(
            ReplayRect(ReplayType.Button, 42, contentTop + 42, 84, 84),
        )
    }

    @Test
    fun textButton() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.wrapContentWidth()) {
                TextButton(onClick = {}) {
                    Text("Button Text")
                }
                TextButton(onClick = {}) {
                    Text("short")
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 13)
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Button, 0, contentTop + 21, 351, 126))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 28, contentTop + 56, 295, 57))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Button, 0, contentTop + 189, 224, 126))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 45, contentTop + 224, 135, 57))
    }

    @Test
    fun textButtonIgnoreOneButtonOnly() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.wrapContentWidth()) {
                TextButton(onClick = {}) {
                    Text("Button Text")
                }
                TextButton(onClick = {}, modifier = Modifier.captureIgnore(ignoreSubTree = false)) {
                    Text("short")
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 13)
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Button, 0, contentTop + 21, 351, 126))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 28, contentTop + 56, 295, 57))
        assertThatTextRects(capture).doesNotContain(ReplayRect(ReplayType.Button, 0, contentTop + 189, 224, 126))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 45, contentTop + 224, 135, 57))
    }

    @Test
    fun textButtonIgnoreOneFullTextButton() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Column(Modifier.wrapContentWidth()) {
                TextButton(onClick = {}) {
                    Text("Button Text")
                }
                TextButton(onClick = {}, modifier = Modifier.captureIgnore(ignoreSubTree = true)) {
                    Text("short")
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 13)
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Button, 0, contentTop + 21, 351, 126))
        assertThatTextRects(capture).contains(ReplayRect(ReplayType.Label, 28, contentTop + 56, 295, 57))
        assertThatTextRects(capture).doesNotContain(ReplayRect(ReplayType.Button, 0, contentTop + 189, 224, 126))
        assertThatTextRects(capture).doesNotContain(ReplayRect(ReplayType.Label, 45, contentTop + 224, 135, 57))
    }

    @Test
    fun nestedAndroidViewsInsideLayouts() {
        assumeReferenceGeometry()
        composeRule.setContentWithExplicitRoot {
            Box(Modifier.testTag("root")) {
                Column {
                    AndroidView(::TextView) {
                        it.layoutParams = ViewGroup.LayoutParams(200, 80)
                        it.text = "hi"
                    }
                    AndroidView(::Button) {
                        it.layoutParams = ViewGroup.LayoutParams(200, 80)
                        it.text = "short"
                    }
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 10)
        // Column
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 160))
        // AndroidView w/TextView Top (width reflects the text length
        assertThat(capture).contains(ReplayRect(ReplayType.Label, 3, contentTop, 33, 37))
        // AndroidView w/Button Bottom
        assertThat(capture).contains(ReplayRect(ReplayType.Button, 0, contentTop + 80, 200, 80))
    }

    /**
     * Rect order is drawing order, so an embedded Android view and everything beneath it must land
     * between the Compose siblings that surround it.
     */
    @Test
    fun embeddedAndroidViewGroupKeepsItsPlaceAmongComposeSiblings() {
        composeRule.setContentWithExplicitRoot {
            Column {
                Text("before")
                AndroidView({ context ->
                    LinearLayout(context).apply {
                        // No text, so each button maps to a single Button rect
                        addView(Button(context), ViewGroup.LayoutParams(200, 80))
                        addView(Button(context), ViewGroup.LayoutParams(200, 80))
                    }
                })
                Text("after")
            }
        }

        val capture = verifyReplayScreen()
        val ordered = capture.filter { it.type == ReplayType.Label || it.type == ReplayType.Button }
        assertThat(ordered.map { it.type })
            .containsExactly(ReplayType.Label, ReplayType.Button, ReplayType.Button, ReplayType.Label)
            .inOrder()
        // The embedded group's own children stay left to right
        assertThat(ordered[1].x).isLessThan(ordered[2].x)
        // The labels are the Compose texts above and below the embedded group
        assertThat(ordered[0].y).isLessThan(ordered[1].y)
        assertThat(ordered[3].y).isGreaterThan(ordered[2].y)
    }

    @Test
    fun scanningHandlesDialog() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(300.toDp(), 400.toDp())
                }
            Box(
                Modifier
                    .testTag("parent")
                    .size(width, height),
            ) {
                Dialog(onDismissRequest = {}) {
                    Box(
                        Modifier
                            .testTag("child")
                            .size(width / 2, height / 2),
                    )
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 9)
        // Parent Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 300, 400))
        // Dialog - Child Box: should be centered. Transparent because it has no background and so
        // paints nothing; inside an overlay window a generic container is not assumed opaque.
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 645, dialogChildTop, 150, 200))
    }

    @Test
    fun scanningHandlesWrappedDialog() {
        assumeReferenceGeometry()
        @Composable
        fun CustomTestDialog(children: @Composable () -> Unit) {
            Dialog(onDismissRequest = {}, content = children)
        }

        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(300.toDp(), 400.toDp())
                }
            Box(
                Modifier
                    .testTag("parent")
                    .size(width, height),
            ) {
                CustomTestDialog {
                    Box(
                        Modifier
                            .testTag("child")
                            .size(width / 2, height / 2),
                    )
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 9)
        // Parent Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 300, 400))
        // Dialog - Child Box: should be centered. Transparent because it has no background and so
        // paints nothing; inside an overlay window a generic container is not assumed opaque.
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 645, dialogChildTop, 150, 200))
    }

    @Test
    fun scanningHandlesSingleSubcomposeLayout_withSingleChild() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(200.toDp(), 400.toDp())
                }
            Box(Modifier.testTag("parent")) {
                SingleSubcompositionLayout(Modifier.testTag("subcompose-layout")) {
                    Box(
                        Modifier
                            .testTag("child")
                            .size(width, height),
                    )
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 7)
        // Parent Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 400))
        // Child Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 400))
    }

    @Test
    fun scanningHandlesSingleSubcomposeLayout_withMultipleChildren() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(200.toDp(), 400.toDp())
                }
            Box(Modifier.testTag("parent")) {
                SingleSubcompositionLayout(Modifier.testTag("subcompose-layout")) {
                    Box(
                        Modifier
                            .testTag("child1")
                            .size(width, height),
                    )
                    Box(
                        Modifier
                            .testTag("child2")
                            .size(width, height),
                    )
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 8)
        // Parent Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 800))
        // Child Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 400))
        // Child Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 400, 200, 400))
    }

    @Test
    fun scanningHandlesSingleSubcomposeLayout_withMultipleSubcompositionsAndChildren() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(200.toDp(), 400.toDp())
                }
            Box(Modifier.testTag("parent")) {
                MultipleSubcompositionLayout(
                    Modifier.testTag("subcompose-layout"),
                    firstChildren = {
                        Box(
                            Modifier
                                .testTag("child1.1")
                                .size(width, height),
                        )
                        Box(
                            Modifier
                                .testTag("child1.2")
                                .size(width, height),
                        )
                    },
                    secondChildren = {
                        Box(
                            Modifier
                                .testTag("child2.1")
                                .size(width, height),
                        )
                        Box(
                            Modifier
                                .testTag("child2.2")
                                .size(width, height),
                        )
                    },
                )
            }
        }

        val capture = verifyReplayScreen(viewCount = 10)
        // Parent Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 1600))
        // First Children - Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 400))
        // First Children - Box 2
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 400, 200, 400))
        // Second Children - Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 800, 200, 400))
        // Second Children - Box 2
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 1200, 200, 400))
    }

    @Test
    fun scanningHandlesSiblingSubcomposeLayouts() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(200.toDp(), 400.toDp())
                }
            Column(Modifier.testTag("parent")) {
                SingleSubcompositionLayout(Modifier.testTag("subcompose-layout1")) {
                    Box(
                        Modifier
                            .testTag("child1")
                            .size(width, height),
                    )
                }
                SingleSubcompositionLayout(Modifier.testTag("subcompose-layout2")) {
                    Box(
                        Modifier
                            .testTag("child2")
                            .size(width, height),
                    )
                }
            }
        }

        val capture = verifyReplayScreen(viewCount = 8)
        // Child Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 400))
        // Child Box 2
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 400, 200, 400))
    }

    @Test
    fun scanningHandlesLazyLists() {
        composeRule.setContent {
            Box(Modifier.testTag("parent")) {
                LazyColumn(Modifier.testTag("list")) {
                    items(listOf(1, 2, 3)) {
                        Box(Modifier.testTag("child:$it"))
                        if (it % 2 == 0) {
                            Box(Modifier.testTag("child:$it (even)"))
                        }
                    }
                }
            }
        }

        // TODO(snowp): Use non-empty views
        verifyReplayScreen(viewCount = 4)
    }

    @Test
    fun scanningSubcomposition_includesSize() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (width, height) =
                with(LocalDensity.current) {
                    Pair(200.toDp(), 400.toDp())
                }

            Box(Modifier.testTag("parent")) {
                MultipleSubcompositionLayout(
                    Modifier.testTag("subcompose-layout"),
                    firstChildren = {
                        Box(
                            Modifier
                                .testTag("child1")
                                .size(width, height),
                        )
                        Box(
                            Modifier
                                .testTag("child2")
                                .size(width, height),
                        )
                    },
                    secondChildren = {
                        Box(
                            Modifier
                                .testTag("child3")
                                .size(width, height),
                        )
                    },
                )
            }
        }

        val capture = verifyReplayScreen(viewCount = 9)
        // Parent Box
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 1200))
        // First Children - Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop, 200, 400))
        // First Children - Box 2
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 400, 200, 400))
        // Second Children - Box 1
        assertThat(capture).contains(ReplayRect(ReplayType.TransparentView, 0, contentTop + 800, 200, 400))
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test
    fun scanningHandlesModalBottomSheet() {
        assumeReferenceGeometry()
        composeRule.setContent {
            val (_, _) = with(LocalDensity.current) {
                Pair(200.dp.toPx().toInt(), 400.dp.toPx().toInt())
            }

            // Background content (the activity window)
            Box(
                modifier = Modifier
                    .size(width = 200.dp, height = 400.dp)
                    .testTag("background"),
            ) {
                Button(onClick = { }) {
                    Text("Show Bottom Sheet")
                }
            }

            ModalBottomSheet(
                onDismissRequest = { },
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("bottom_sheet"),
                ) {
                    Text("Bottom Sheet Title")
                    Button(onClick = { }) {
                        Text("Dismiss")
                    }
                }
            }
        }

        composeRule.waitForIdle()

        val capture = verifyReplayScreen(viewCount = 10)

        // Find indices of background and bottom sheet elements
        val backgroundButtonIndex = capture.indexOfFirst {
            it.type == ReplayType.Button && it.y < 400
        }
        val bottomSheetTitleIndex = capture.indexOfFirst {
            it.type == ReplayType.Label && it.y > 2000
        }
        val bottomSheetButtonIndex = capture.indexOfFirst {
            it.type == ReplayType.Button && it.y > 2000
        }

        // Verify elements exist
        assertThat(backgroundButtonIndex).isAtLeast(0)
        assertThat(bottomSheetTitleIndex).isAtLeast(0)
        assertThat(bottomSheetButtonIndex).isAtLeast(0)

        // Verify bottom sheet elements appear after background elements (on top)
        assertThat(bottomSheetTitleIndex).isGreaterThan(backgroundButtonIndex)
        assertThat(bottomSheetButtonIndex).isGreaterThan(backgroundButtonIndex)

        // Verify background button is captured (from the main activity window)
        val hasBackgroundButton = capture.any {
            it.type == ReplayType.Button && it.y < 400
        }
        assertThat(hasBackgroundButton).isTrue()

        // Verify bottom sheet content appears (from the dialog window)
        val hasBottomSheetTitle = capture.any {
            it.type == ReplayType.Label && it.y > 2000
        }
        val hasBottomSheetButton = capture.any {
            it.type == ReplayType.Button && it.y > 2000
        }

        assertThat(hasBottomSheetTitle).isTrue()
        assertThat(hasBottomSheetButton).isTrue()

        // Verify multiple root views exist (main window + bottom sheet dialog window)
        val fullScreenViews = capture.filter {
            it.width == 1440 && it.height == 2560
        }
        assertThat(fullScreenViews.size).isAtLeast(2)
    }

    @Test
    fun scanningHandlesAlertDialog() {
        composeRule.setContent {
            // Background content (the activity window)
            Box(
                modifier = Modifier
                    .size(width = 200.dp, height = 400.dp)
                    .testTag("background"),
            ) {
                androidx.compose.material3.Button(onClick = { }) {
                    androidx.compose.material3.Text("Show Dialog")
                }
            }

            androidx.compose.material3.AlertDialog(
                onDismissRequest = { },
                title = { androidx.compose.material3.Text("Alert Title") },
                text = { androidx.compose.material3.Text("This is the alert message content") },
                confirmButton = {
                    androidx.compose.material3.Button(onClick = { }) {
                        androidx.compose.material3.Text("Confirm")
                    }
                },
                dismissButton = {
                    androidx.compose.material3.Button(onClick = { }) {
                        androidx.compose.material3.Text("Dismiss")
                    }
                }
            )
        }

        composeRule.waitForIdle()

        val capture = verifyReplayScreen(viewCount = 10)

        val screen = capture.maxByOrNull { it.width * it.height }
        require(screen != null) { "Could not determine screen bounds from capture" }
        val screenWidth = screen.width
        val screenHeight = screen.height

        // 1. Z-Index Verification: Dialog elements should be drawn after (on top of) background elements.
        val backgroundButtonIndex = capture.indexOfFirst {
            it.type == ReplayType.Button && it.y < screenHeight / 3
        }
        assertThat(backgroundButtonIndex).isAtLeast(0)

        // In Material dialogs, there's a scrim view behind the dialog that is the full width
        // of the screen. We need to filter this out to correctly calculate the dialog bounds.
        val dialogElements = capture.filter { it.y > screenHeight / 3 && it.width < screenWidth }
        assertThat(dialogElements).isNotEmpty()

        val firstDialogElementIndex = capture.indexOf(dialogElements.first())
        assertThat(firstDialogElementIndex).isGreaterThan(backgroundButtonIndex)

        // Verify we have the expected dialog elements
        val dialogButtons = dialogElements.filter { it.type == ReplayType.Button }
        val dialogLabels = dialogElements.filter { it.type == ReplayType.Label }
        assertThat(dialogButtons).hasSize(2)
        assertThat(dialogLabels.size).isAtLeast(2) // title, message, and button labels

        // 2. Centering Verification
        val dialogLeft = dialogElements.minOf { it.x }
        val dialogRight = dialogElements.maxOf { it.x + it.width }
        val dialogTop = dialogElements.minOf { it.y }
        val dialogBottom = dialogElements.maxOf { it.y + it.height }

        // Check that the dialog is narrower than the screen.
        assertThat(dialogRight - dialogLeft).isLessThan(screenWidth)

        // Check for horizontal centering with a small tolerance.
        val leftMargin = dialogLeft
        val rightMargin = screenWidth - dialogRight
        assertThat(leftMargin.toDouble()).isWithin(20.0).of(rightMargin.toDouble())

        // Check for vertical centering with a generous tolerance.
        val topMargin = dialogTop
        val bottomMargin = screenHeight - dialogBottom
        assertThat(topMargin.toDouble()).isWithin(screenHeight / 4.0).of(bottomMargin.toDouble())

        // 3. Verify multiple root views exist (main window + dialog window)
        val fullScreenViews = capture.filter { it.width == screenWidth && it.height == screenHeight }
        assertThat(fullScreenViews.size).isAtLeast(2)
    }

    /**
     * Wrap the call to SubcomposeLayout, since real code almost never calls SubcomposeLayout
     * directly in line, so this more accurately represents a real use case.
     */
    @Composable
    private fun SingleSubcompositionLayout(
        modifier: Modifier,
        children: @Composable () -> Unit,
    ) {
        SubcomposeLayout(modifier) { constraints ->
            val placeables =
                subcompose(Unit, children)
                    .map { it.measure(constraints) }

            layout(
                width = placeables.maxOfOrNull { it.width } ?: 0,
                height = placeables.sumOf { it.height },
            ) {
                placeables.fold(0) { y, placeable ->
                    placeable.placeRelative(0, y)
                    y + placeable.height
                }
            }
        }
    }

    /**
     * Like [SingleSubcompositionLayout] but creates two subcompositions, and lays out all children
     * from both compositions in a column.
     */
    @Composable
    private fun MultipleSubcompositionLayout(
        modifier: Modifier,
        firstChildren: @Composable () -> Unit,
        secondChildren: @Composable () -> Unit,
    ) {
        SubcomposeLayout(modifier) { constraints ->
            val placeables =
                listOf(
                    subcompose(0, firstChildren),
                    subcompose(1, secondChildren),
                ).flatten().map { it.measure(constraints) }

            layout(
                width = placeables.maxOfOrNull { it.width } ?: 0,
                height = placeables.sumOf { it.height },
            ) {
                placeables.fold(0) { y, placeable ->
                    placeable.placeRelative(0, y)
                    y + placeable.height
                }
            }
        }
    }
}
