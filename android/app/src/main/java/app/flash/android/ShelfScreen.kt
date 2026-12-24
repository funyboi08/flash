package app.flash.android

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch

private const val CARD = 0.83f // how much of the screen's width a carried card takes
/** The clear glass around a carried card, the same as on the computer's screen. Only painted, so it follows the finger without effort. */
private val CLEAR = Brush.linearGradient(0f to Color(0x6BFFFFFF), 0.38f to Color(0x479696BE), 0.7f to Color(0x4D5A5A8C), 1f to Color(0x57FFFFFF))

@Composable
fun ShelfScreen(model: FlashModel, onOpen: (ShelfItem) -> Unit, onSheet: ((@Composable () -> Unit)?) -> Unit, onEnterCode: () -> Unit) {
    val pickMedia = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(50)) { model.add(it) }
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { model.add(it) }
    var carry by remember { mutableStateOf<Carry?>(null) }
    val inHand by remember { derivedStateOf { carry?.takeIf { it.leave.value < 1f }?.item } }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val screen = LocalWindowInfo.current.containerSize
    val w = screen.width.toFloat()
    val h = screen.height.toFloat()

    fun closeSheet() = onSheet(null)
    fun choices(title: String?, list: List<Choice>) = onSheet { ChoiceSheet(title, list, ::closeSheet) }

    fun finish(c: Carry, vx: Float, vy: Float) {
        if (c.letGo) return
        c.letGo = true
        val xfer = c.xfer
        val sent = isSent(c.reach, vx, vy)
        if (sent && xfer == null) model.notConnected()
        scope.launch {
            if (sent && xfer != null) {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                model.drop(c.item, xfer, c.reach, maxOf(0f, vx * c.reach.edge.x + vy * c.reach.edge.y))
                c.leave.animateTo(1f, tween(190, easing = FastOutLinearInEasing))
                c.leave.animateTo(2f, tween(420)) // the glow it leaves behind
            } else {
                if (xfer != null) model.putBack(xfer)
                c.lift.animateTo(0f, spring(Spring.DampingRatioLowBouncy, Spring.StiffnessMediumLow))
            }
            if (carry === c) carry = null
        }
    }

    val back = rememberBackdrop()

    Box(Modifier.fillMaxSize()) { Box(Modifier.fillMaxSize().behindGlass(back).night()) {
        if (model.items.isEmpty()) {
            Column(Modifier.align(Alignment.Center).padding(40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Label("Your shelf is empty", size = 20.sp, weight = FontWeight.Bold)
                Label("Tap + to add photos, videos or files. Then press and hold one and carry it off the edge.\n\nOr tap Share in your gallery or any other app and pick Flash.\n\nFiles dropped on Flash on your computer land here.", Modifier.padding(top = 8.dp), color = Ink.dim, align = TextAlign.Center)
            }
        }
        LazyVerticalGrid(
            GridCells.Fixed(2), Modifier.fillMaxSize(), userScrollEnabled = carry == null,
            contentPadding = PaddingValues(14.dp, WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + 14.dp, 14.dp, 130.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            items(model.items, key = { it.id }) { item ->
                Tile(
                    item, away = inHand === item, Modifier.animateItem(),
                    onOpen = { if (!item.arriving) onOpen(item) },
                    onMenu = {
                        if (item.busy) choices(item.name, listOf(
                            Choice(if (item.sending) "Cancel sending" else "Cancel receiving", danger = true) { model.cancel(item) },
                        )) else choices(item.name, listOf(
                            Choice("Send to ${model.computer?.name ?: "computer"}") { model.send(item) },
                            Choice("Open") { onOpen(item) },
                            Choice("Remove from shelf", "The file stays on your phone", danger = true) { model.remove(item) },
                        ))
                    },
                    onSend = { model.send(item) },
                    onCancel = { model.cancel(item) },
                    onLift = { home, finger ->
                        if (carry == null && !item.busy) {
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            carry = Carry(item, home, finger).also { c ->
                                c.xfer = model.lift(item)
                                scope.launch { c.lift.animateTo(1f, spring(0.78f, Spring.StiffnessMediumLow)) }
                            }
                        }
                    },
                    onMove = { finger ->
                        carry?.takeIf { it.item === item && !it.letGo }?.let { c ->
                            val before = c.reach
                            c.finger = finger
                            c.reach = reach(finger, c.start, w, h, w * CARD, before.edge.takeIf { before.near > 0 })
                            if ((before.out > 0.42f) != (c.reach.out > 0.42f)) haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            c.xfer?.let { model.move(it, c.reach) }
                        }
                    },
                    onEnd = { vx, vy -> carry?.takeIf { it.item === item }?.let { finish(it, vx / w, vy / w) } },
                )
            }
        } }

        // The clock stays readable above bright pictures.
        Box(Modifier.fillMaxWidth().height(WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + 18.dp).background(Brush.verticalGradient(listOf(Ink.black.copy(alpha = 0.7f), Color.Transparent))))
        // A soft shade so tiles don't run into the bar. The glass of the bar looks past it.
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(140.dp).background(Brush.verticalGradient(listOf(Color.Transparent, Ink.black.copy(alpha = 0.78f)))))
        CompositionLocalProvider(LocalBackdrop provides back) { Row(
            Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(16.dp, 0.dp, 16.dp, 10.dp).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            val change = {
                val now = model.computer
                val others = model.known.filter { it.id != now?.id }.map { c -> Choice(c.name, "Paired") { model.choose(c) } }
                choices(null, listOf(Choice(now?.name ?: "", if (model.online) "Connected" else "Looking for it on this Wi‑Fi…", dot = model.online) {}) + others +
                    Choice("Connect another computer") { model.choose(null) })
            }
            Row(
                Modifier.weight(1f, fill = false).press(onClick = change).height(52.dp).glass().padding(start = 17.dp, end = 16.dp)
                    .semantics(mergeDescendants = true) { contentDescription = if (model.online) "Connected" else "Not connected" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LaptopIcon()
                Label(model.computer?.name ?: "", Modifier.padding(horizontal = 9.dp).weight(1f, fill = false), weight = FontWeight.SemiBold, lines = 1)
                Dot(if (model.online) Ink.green else Color(0xFF5A5A60), 7.dp)
            }
            RoundButton("Add files", {
                choices(null, listOf(
                    Choice("Photos and videos") { pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) },
                    Choice("Files") { pickFiles.launch(arrayOf("*/*")) },
                ))
            }) { PlusIcon() }
            Label(if (model.items.size == 1) "1 item" else "${model.items.size} items", Modifier.padding(start = 3.dp), 14.sp, lines = 1)
            Spacer(Modifier.weight(0.01f))
            RoundButton("More", {
                choices(null, listOfNotNull(
                    Choice("Change computer") { model.choose(null) },
                    Choice("Enter code or address") { onEnterCode() },
                    if (model.stayReady) Choice("Receive in the background", "On. Files arrive even while Flash is closed", dot = true) { model.stayReady(false) }
                    else Choice("Receive in the background", "Off. Files arrive only while Flash is open") { model.stayReady(true) },
                    Choice("Clear the shelf", "Files stay on your phone") { model.clear() }.takeIf { model.items.isNotEmpty() },
                    model.computer?.let { c -> Choice("Forget ${c.name}", danger = true) { model.forget(c) } },
                ))
            }) { MoreIcon() }
        } }

        carry?.let { CarriedCard(it, w, h) }
    }
}

@Composable
private fun Tile(
    item: ShelfItem, away: Boolean, modifier: Modifier, onOpen: () -> Unit, onMenu: () -> Unit, onSend: () -> Unit, onCancel: () -> Unit,
    onLift: (Rect, Offset) -> Unit, onMove: (Offset) -> Unit, onEnd: (Float, Float) -> Unit,
) {
    var bounds by remember { mutableStateOf(Rect.Zero) }
    Column(modifier) {
        Box(
            Modifier.fillMaxWidth().aspectRatio(1f).onGloballyPositioned { bounds = it.boundsInRoot() }
                .alpha(if (away) 0f else 1f)
                .clip(RoundedCornerShape(26.dp)).background(Ink.sheet).rim(26.dp, 0.7f)
                .clickable(onClickLabel = "Open", onClick = onOpen)
                .semantics {
                    contentDescription = item.name
                    customActions = listOf(
                        if (item.busy) CustomAccessibilityAction("Cancel") { onCancel(); true }
                        else CustomAccessibilityAction("Send to computer") { onSend(); true },
                    )
                }
                .pointerInput(item.id) {
                    val speed = VelocityTracker()
                    var origin = Offset.Zero
                    detectDragGesturesAfterLongPress(
                        onDragStart = { at -> speed.resetTracking(); origin = bounds.topLeft; onLift(bounds, origin + at) },
                        onDragEnd = { val v = speed.calculateVelocity(); onEnd(v.x, v.y) },
                        onDragCancel = { onEnd(0f, 0f) },
                    ) { change, _ ->
                        change.consume()
                        speed.addPosition(change.uptimeMillis, change.position)
                        onMove(origin + change.position)
                    }
                },
        ) {
            if (!item.busy || item.picture != null) Picture(item, Modifier.fillMaxSize().alpha(if (item.busy) 0.4f else 1f), 24.sp)
            if (item.busy) Box(
                Modifier.align(Alignment.Center).size(76.dp).clip(CircleShape).clickable(onClickLabel = "Cancel", role = Role.Button, onClick = onCancel)
                    .semantics { contentDescription = "Cancel ${item.name}" },
                Alignment.Center,
            ) {
                Canvas(Modifier.size(58.dp)) {
                    val s = 5.dp.toPx()
                    drawCircle(Color(0x8C0E0E20))
                    drawCircle(Color.White.copy(alpha = 0.26f), style = Stroke(s))
                    drawArc(Ink.gold, -90f, 360 * item.progress, false, style = Stroke(s, cap = StrokeCap.Round))
                    val arm = 7.5.dp.toPx() // a cross: tap it to stop
                    for (d in listOf(1f, -1f)) drawLine(Color.White, center - Offset(arm, arm * d), center + Offset(arm, arm * d), 2.6.dp.toPx(), StrokeCap.Round)
                }
            } else if (item.isVideo) PlayIcon(54.dp, Modifier.align(Alignment.Center))
        }
        Row(Modifier.fillMaxWidth().padding(start = 3.dp), verticalAlignment = Alignment.CenterVertically) {
            Label(item.name, Modifier.weight(1f), weight = FontWeight.SemiBold, lines = 1)
            Box(
                Modifier.size(44.dp, 40.dp).clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onMenu)
                    .semantics { contentDescription = "More for ${item.name}" },
                Alignment.Center,
            ) { MoreIcon(18.dp, Ink.dim) }
        }
        val clock = remember(item.addedAt) { SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(item.addedAt)) }
        Label(
            when { item.sending -> "Sending…"; item.arriving -> "Receiving…"; item.from != null -> "${sizeText(item.size)} · from ${item.from}"; else -> "${sizeText(item.size)} · $clock" }, Modifier.padding(start = 3.dp), 13.sp, Ink.dim, lines = 1)
    }
}

/** The file's picture, or its type in big letters when it has none. */
@Composable
private fun Picture(item: ShelfItem, modifier: Modifier, letters: androidx.compose.ui.unit.TextUnit) = Box(modifier) {
    val picture = item.picture
    if (picture != null) {
        Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        // A document's picture is its icon, which already says what it is.
        if (item.isImage || item.isVideo) Label(item.badge, Modifier.align(Alignment.BottomStart).padding(14.dp, 10.dp), 13.sp, Color.White.copy(alpha = 0.8f), FontWeight.SemiBold)
    } else Label(item.badge, Modifier.align(Alignment.Center), letters, Ink.dim, FontWeight.Bold)
}

@Composable
private fun CarriedCard(c: Carry, w: Float, h: Float) {
    val r = c.reach
    val lift = c.lift.value
    val leave = c.leave.value
    val card = w * CARD
    val going = leave.coerceAtMost(1f)
    val out = r.out + (1.15f - r.out) * going
    val held = cardCenter(c.finger, r.copy(out = if (going > 0) out else r.out), w, h, card)
    val center = lerp(c.home.center, held, lift)
    val glow = (r.near * lift * (1 - (leave - 1).coerceIn(0f, 1f))).coerceIn(0f, 1f)

    Canvas(Modifier.fillMaxSize()) {
        drawRect(Color.Black.copy(alpha = (0.82f * lift * (1 - (leave - 1).coerceIn(0f, 1f))).coerceIn(0f, 1f)))
        if (glow > 0.01f) {
            val at = when (r.edge) {
                Edge.Left -> Offset(0f, r.along * h); Edge.Right -> Offset(w, r.along * h)
                Edge.Top -> Offset(r.along * w, 0f); Edge.Bottom -> Offset(r.along * w, h)
            }
            val size = w * (0.35f + 0.6f * glow)
            drawCircle(Brush.radialGradient(listOf(Color.White.copy(alpha = 0.85f * glow), Ink.gold.copy(alpha = 0.6f * glow), Ink.blue.copy(alpha = 0.22f * glow), Color.Transparent), at, size), size, at)
        }
    }
    if (going < 1f) {
        val side = with(LocalDensity.current) { card.toDp() }
        val small = c.home.width / card
        val scale = small + (1 - small) * lift
        Box(
            Modifier.size(side).graphicsLayer {
                translationX = center.x - card / 2
                translationY = center.y - card / 2
                scaleX = scale; scaleY = scale
            }.clip(RoundedCornerShape(78.dp)).background(CLEAR).rim(78.dp, 1.5f).padding((22 * lift.coerceIn(0f, 1f)).dp),
            Alignment.Center,
        ) {
            Picture(c.item, Modifier.fillMaxSize().clip(RoundedCornerShape(56.dp)).background(Color(0xFF2A2A34)), 48.sp)
            if (c.item.isVideo) PlayIcon(92.dp)
        }
    }
}
