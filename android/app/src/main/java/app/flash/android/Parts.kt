package app.flash.android

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

object Ink {
    val black = Color(0xFF000000)
    val smoke = Color(0x470C0C1C) // the shade in small pieces of glass
    val thick = Color(0x8C0E0E20) // and in panels full of text
    val sheet = Color(0x17FFFFFF)
    val line = Color(0x38FFFFFF)
    val text = Color(0xFFF5F5F7)
    val dim = Color(0xBAEEEEF8)
    val dark = Color(0xFF241A00) // on gold
    val gold = Color(0xFFFFC83D)
    val blue = Color(0xFF5C61FF)
    val green = Color(0xFF34C759)
    val red = Color(0xFFFF6257)
}

@Composable
fun Label(
    text: String, modifier: Modifier = Modifier, size: TextUnit = 15.sp, color: Color = Ink.text,
    weight: FontWeight = FontWeight.Normal, lines: Int = Int.MAX_VALUE, align: TextAlign = TextAlign.Start,
) = BasicText(
    text, modifier, TextStyle(color, size, weight, textAlign = align, lineHeight = size * 1.32f),
    maxLines = lines, overflow = TextOverflow.Ellipsis,
)

@Composable
fun RoundButton(name: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: @Composable () -> Unit) = Box(
    modifier.press(onClick = onClick).size(52.dp).glass().semantics { contentDescription = name },
    Alignment.Center,
) { icon() }

@Composable
fun TextButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, strong: Boolean = false) = Box(
    modifier.press(onClick = onClick).then(if (strong) Modifier.gold() else Modifier.glass()).heightIn(min = 52.dp).padding(horizontal = 24.dp),
    Alignment.Center,
) { Label(text, color = if (strong) Ink.dark else Ink.text, weight = FontWeight.SemiBold, lines = 1) }

/** The one thing to do next: glass coloured with the bolt's gold. */
fun Modifier.gold() = drawBehind {
    val r = CornerRadius(size.minDimension / 2)
    drawRoundRect(Brush.verticalGradient(listOf(Color(0xFFFFD766), Color(0xFFFFBE2B))), cornerRadius = r)
    val s = 1.dp.toPx()
    drawRoundRect(Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.8f), Color.White.copy(alpha = 0.05f), Color(0x40784600))), Offset(s / 2, s / 2), Size(size.width - s, size.height - s), r, style = Stroke(s))
}

class Choice(val text: String, val sub: String? = null, val danger: Boolean = false, val dot: Boolean = false, val run: () -> Unit)

/** A panel of glass that rises over the bottom of the screen. Everything outside it closes it. */
@Composable
fun Sheet(onClose: () -> Unit, content: @Composable () -> Unit) {
    val quiet = remember { MutableInteractionSource() }
    val up = remember { Animatable(0f) }
    LaunchedEffect(Unit) { up.animateTo(1f, spring(0.82f, 520f)) }
    Box(
        Modifier.fillMaxSize().drawBehind { drawRect(Color.Black.copy(alpha = 0.4f * up.value.coerceIn(0f, 1f))) }.clickable(quiet, null, onClickLabel = "Close", onClick = onClose)
            .navigationBarsPadding().imePadding(),
        Alignment.BottomCenter,
    ) {
        Column(
            Modifier.padding(12.dp).graphicsLayer { translationY = (1 - up.value) * 60.dp.toPx(); alpha = up.value.coerceIn(0f, 1f) }
                .fillMaxWidth().glass(34.dp, Ink.thick, blur = 14.dp, bend = 34.dp).clip(RoundedCornerShape(34.dp))
                .clickable(quiet, null) {}.padding(vertical = 12.dp),
        ) { content() }
    }
}

@Composable
fun ChoiceSheet(title: String?, choices: List<Choice>, onClose: () -> Unit) = Sheet(onClose) {
    if (title != null) Label(title, Modifier.padding(22.dp, 10.dp, 22.dp, 6.dp), 13.sp, Ink.dim, lines = 2)
    for (c in choices) {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { onClose(); c.run() }.heightIn(min = 54.dp).padding(22.dp, 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Label(c.text, size = 16.sp, color = if (c.danger) Ink.red else Ink.text, weight = FontWeight.Medium, lines = 2)
                if (c.sub != null) Label(c.sub, size = 13.sp, color = Ink.dim, lines = 2)
            }
            if (c.dot) { Spacer(Modifier.width(12.dp)); Dot(Ink.green) }
        }
    }
}

@Composable
fun Dot(color: Color, size: Dp = 9.dp) = Box(Modifier.size(size).background(color, CircleShape))

// ---------- icons, drawn by hand so the app needs no icon library ----------

@Composable
fun PlusIcon(size: Dp = 20.dp) = Canvas(Modifier.size(size)) {
    val s = 2.2.dp.toPx()
    val m = this.size.width / 2
    drawLine(Ink.text, Offset(m, s), Offset(m, this.size.height - s), s, StrokeCap.Round)
    drawLine(Ink.text, Offset(s, m), Offset(this.size.width - s, m), s, StrokeCap.Round)
}

@Composable
fun MoreIcon(size: Dp = 22.dp, color: Color = Ink.text) = Canvas(Modifier.size(size)) {
    for (i in -1..1) drawCircle(color, this.size.width * 0.095f, center + Offset(i * this.size.width * 0.32f, 0f))
}

@Composable
fun CloseIcon(size: Dp = 16.dp) = Canvas(Modifier.size(size)) {
    val s = 2.2.dp.toPx()
    drawLine(Ink.text, Offset(s, s), Offset(this.size.width - s, this.size.height - s), s, StrokeCap.Round)
    drawLine(Ink.text, Offset(this.size.width - s, s), Offset(s, this.size.height - s), s, StrokeCap.Round)
}

@Composable
fun LaptopIcon(size: Dp = 24.dp) = Canvas(Modifier.size(size)) {
    val s = 1.8.dp.toPx()
    val w = this.size.width
    drawRoundRect(Ink.text, Offset(w * .16f, w * .2f), Size(w * .68f, w * .46f), CornerRadius(w * .08f), Stroke(s))
    drawLine(Ink.text, Offset(w * .03f, w * .8f), Offset(w * .97f, w * .8f), s, StrokeCap.Round)
}

@Composable
fun PlayIcon(size: Dp, modifier: Modifier = Modifier) = Canvas(modifier.size(size)) {
    drawCircle(Color.Black.copy(alpha = 0.42f))
    val r = this.size.width / 2
    val p = Path().apply {
        moveTo(center.x - r * .2f, center.y - r * .3f); lineTo(center.x + r * .32f, center.y); lineTo(center.x - r * .2f, center.y + r * .3f); close()
    }
    drawPath(p, Color.White)
}

/** The bolt from the app icon. */
@Composable
fun BoltIcon(size: Dp, color: Color) = Canvas(Modifier.size(size)) {
    val k = this.size.width / 1024f
    val p = Path().apply {
        val points = listOf(620f to 110f, 290f to 566f, 486f to 566f, 392f to 914f, 748f to 440f, 546f to 440f)
        points.forEachIndexed { i, (x, y) -> if (i == 0) moveTo(x * k, y * k) else lineTo(x * k, y * k) }
        close()
    }
    drawPath(p, color)
    drawPath(p, color, style = Stroke(56 * k, join = StrokeJoin.Round))
}
