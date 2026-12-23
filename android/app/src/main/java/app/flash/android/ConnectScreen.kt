package app.flash.android

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ConnectScreen(model: FlashModel, onEnterCode: () -> Unit) {
    var picked by remember { mutableStateOf<String?>(null) }
    var tapped by remember { mutableStateOf(false) }
    val target = model.found.find { it.id == picked } ?: model.found.firstOrNull()
    val state = model.pairing
    val waiting = state is Pairing.Waiting || state == Pairing.Reaching

    Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.weight(1f).fillMaxWidth(), Arrangement.Center, Alignment.CenterHorizontally) {
            val (small, big) = when {
                state is Pairing.Waiting -> "Now click Allow on" to state.name
                state == Pairing.Reaching -> "Connecting to" to (target?.name ?: "your computer")
                target != null -> "Hold your phone next to" to target.name
                else -> "Looking for" to "your computer"
            }
            Label(small, size = 17.sp, color = Ink.dim, align = TextAlign.Center)
            Label(big, Modifier.padding(top = 4.dp), 30.sp, weight = FontWeight.Bold, lines = 2, align = TextAlign.Center)
        }

        HoldCircle(enabled = target != null && !waiting, busy = waiting || target == null, lit = target != null || waiting, onTap = { tapped = true }) { target?.let(model::connect) }

        Column(Modifier.weight(1f).fillMaxWidth().padding(top = 26.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            val hint = when {
                state is Pairing.Failed -> state.message
                state is Pairing.Waiting -> "It’s in the top right corner of the computer’s screen."
                waiting -> ""
                target != null -> if (tapped) "Keep holding until the ring is full" else "Press and hold to connect"
                else -> "Open Flash on your computer. Both need to be on the same Wi‑Fi."
            }
            Label(hint, Modifier.padding(horizontal = 12.dp), color = if (state is Pairing.Failed) Ink.red else Ink.dim, align = TextAlign.Center)
            Spacer(Modifier.height(20.dp))
            if (model.found.size > 1 && !waiting) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (f in model.found.take(6)) {
                        val on = f.id == target?.id
                        Box(
                            Modifier.clip(RoundedCornerShape(24.dp)).border(1.dp, if (on) Ink.gold else Ink.line, RoundedCornerShape(24.dp))
                                .clickable(role = Role.RadioButton) { picked = f.id }.heightIn(min = 48.dp).padding(horizontal = 16.dp),
                            Alignment.Center,
                        ) { Label(f.name, size = 14.sp, color = if (on) Ink.text else Ink.dim, lines = 1) }
                    }
                }
            }
        }
        Row(Modifier.padding(bottom = 14.dp)) {
            if (waiting) TextButton("Cancel", model::stopPairing) else TextButton("Enter code", onEnterCode)
        }
    }
}

@Composable
private fun HoldCircle(enabled: Boolean, busy: Boolean, lit: Boolean, onTap: () -> Unit, onHeld: () -> Unit) {
    val hold = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val held by rememberUpdatedState(onHeld)
    val breath by rememberInfiniteTransition().animateFloat(0f, 1f, infiniteRepeatable(tween(1700), RepeatMode.Reverse))
    val spin by rememberInfiniteTransition().animateFloat(0f, 360f, infiniteRepeatable(tween(1300, easing = LinearEasing)))

    Box(
        Modifier.size(196.dp)
            .drawBehind {
                val h = hold.value
                val r = size.width * (0.62f + 0.1f * breath + 0.7f * h)
                drawCircle(Brush.radialGradient(listOf(Ink.gold.copy(alpha = if (enabled) 0.28f + 0.5f * h else 0.1f), Ink.blue.copy(alpha = 0.12f * (1 + h)), Color.Transparent), center, r), r)
                val inset = 14.dp.toPx()
                val box = Size(size.width - inset * 2, size.height - inset * 2)
                val stroke = Stroke(4.dp.toPx(), cap = StrokeCap.Round)
                if (busy) drawArc(Ink.gold, spin, 80f, false, Offset(inset, inset), box, style = stroke)
                else if (h > 0) drawArc(Ink.gold, -90f, 360 * h, false, Offset(inset, inset), box, style = stroke)
            }
            .semantics {
                contentDescription = "Connect"
                role = Role.Button
                onClick { if (enabled) held(); enabled }
            }
            .pointerInput(enabled) {
                if (!enabled) return@pointerInput
                awaitEachGesture {
                    awaitFirstDown()
                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    val filling = scope.launch {
                        hold.animateTo(1f, tween(700, easing = LinearEasing))
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        held()
                        hold.animateTo(0f, tween(400))
                    }
                    waitForUpOrCancellation()
                    if (hold.value < 1f && filling.isActive) { filling.cancel(); onTap(); scope.launch { hold.animateTo(0f, tween(220)) } }
                }
            },
        Alignment.Center,
    ) {
        Box(Modifier.size(136.dp).background(if (lit) Color.White else Ink.pill, CircleShape), Alignment.Center) {
            BoltIcon(62.dp, if (lit) Ink.black else Ink.dim)
        }
    }
}

@Composable
fun CodeSheet(model: FlashModel, onClose: () -> Unit) {
    var text by remember { mutableStateOf("") }
    var typingAddress by remember { mutableStateOf(false) }
    var wrong by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(typingAddress) { focus.requestFocus() }
    fun go() { if (model.connectTo(text)) onClose() else wrong = true }

    Sheet(onClose) {
        Column(Modifier.padding(22.dp, 12.dp)) {
            Label(if (typingAddress) "Computer’s address" else "Six‑digit code", size = 20.sp, weight = FontWeight.Bold)
            Label(
                if (typingAddress) "It’s in Flash on the computer, under This computer." else "In Flash on the computer, click Show code under Wi‑Fi.",
                Modifier.padding(top = 4.dp), 14.sp, Ink.dim,
            )
            BasicTextField(
                text,
                { t -> wrong = false; text = if (typingAddress) t.take(21) else t.filter(Char::isDigit).take(6) },
                Modifier.padding(top = 16.dp).fillMaxWidth().focusRequester(focus).clip(RoundedCornerShape(16.dp)).background(Ink.black)
                    .border(1.dp, if (wrong) Ink.red else Ink.line, RoundedCornerShape(16.dp)).padding(18.dp, 14.dp)
                    .semantics { contentDescription = if (typingAddress) "Address" else "Code" },
                textStyle = TextStyle(Ink.text, 24.sp, FontWeight.SemiBold, letterSpacing = if (typingAddress) 0.sp else 6.sp),
                keyboardOptions = KeyboardOptions(keyboardType = if (typingAddress) KeyboardType.Uri else KeyboardType.Number, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { go() }),
                singleLine = true, cursorBrush = SolidColor(Ink.gold),
            )
            if (wrong) Label(if (typingAddress) "That isn’t an address like 192.168.1.20" else "That code isn’t right. Check the six digits.", Modifier.padding(top = 8.dp), 14.sp, Ink.red)
            TextButton("Connect", ::go, Modifier.padding(top = 16.dp).fillMaxWidth(), strong = true)
            TextButton(if (typingAddress) "Use a code" else "Type an address instead", { typingAddress = !typingAddress; text = ""; wrong = false }, Modifier.padding(top = 8.dp).fillMaxWidth())
        }
    }
}
