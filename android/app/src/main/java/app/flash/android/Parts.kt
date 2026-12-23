package app.flash.android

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
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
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
    val pill = Color(0xFF1B1B1D)
    val raised = Color(0xFF242427)
    val line = Color(0xFF303034)
    val text = Color(0xFFF5F5F7)
    val dim = Color(0xFF98989F)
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
    modifier.size(50.dp).clip(CircleShape).background(Ink.pill).clickable(role = Role.Button, onClick = onClick)
        .semantics { contentDescription = name },
    Alignment.Center,
) { icon() }

@Composable
fun TextButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, strong: Boolean = false) = Box(
    modifier.clip(RoundedCornerShape(25.dp)).background(if (strong) Ink.text else Ink.pill)
        .clickable(role = Role.Button, onClick = onClick).heightIn(min = 50.dp).padding(horizontal = 22.dp),
    Alignment.Center,
) { Label(text, color = if (strong) Ink.black else Ink.text, weight = FontWeight.SemiBold, lines = 1) }

class Choice(val text: String, val sub: String? = null, val danger: Boolean = false, val dot: Boolean = false, val run: () -> Unit)

/** A dark panel that rises over the bottom of the screen. Everything outside it closes it. */
@Composable
fun Sheet(onClose: () -> Unit, content: @Composable () -> Unit) {
    val quiet = remember { MutableInteractionSource() }
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.6f)).clickable(quiet, null, onClickLabel = "Close", onClick = onClose)
            .navigationBarsPadding().imePadding(),
        Alignment.BottomCenter,
    ) {
        Column(
            Modifier.padding(12.dp).fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(Ink.raised)
                .clickable(quiet, null) {}.padding(vertical = 10.dp),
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
