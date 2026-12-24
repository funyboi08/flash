package app.flash.android

import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlin.math.ceil
import kotlin.math.min

/**
 * Liquid Glass for Android. What lies behind a piece of glass is kept as a drawing, and the glass draws that again,
 * blurred and bent at its rim like light through a lens. The graphics chip does it, and only when something changed.
 * Android 13 and newer bend, 12 only blurs, 10 and 11 get a dark sheet with the same lit edge.
 */
@Stable
class Backdrop(val layer: GraphicsLayer) { var at by mutableStateOf(Offset.Zero) }

val LocalBackdrop = staticCompositionLocalOf<Backdrop?> { null }

@Composable
fun rememberBackdrop(): Backdrop { val layer = rememberGraphicsLayer(); return remember(layer) { Backdrop(layer) } }

/** Everything drawn in here can be seen through the glass that uses [b]. That glass itself must lie outside. */
fun Modifier.behindGlass(b: Backdrop) = onGloballyPositioned { b.at = it.positionInRoot() }.drawWithContent {
    b.layer.record { this@drawWithContent.drawContent() }
    drawLayer(b.layer)
}

/** @param tint laid over what shows through; [bend] how far the rim reaches inwards for its picture; [round] the corners, half the height at most */
@Composable
fun Modifier.glass(round: Dp = 100.dp, tint: Color = Ink.smoke, blur: Dp = 5.dp, bend: Dp = 26.dp, lit: Float = 1f): Modifier {
    val back = LocalBackdrop.current.takeIf { Build.VERSION.SDK_INT >= 31 }
    val lens = rememberGraphicsLayer()
    var at by remember { mutableStateOf(Offset.Zero) }
    return onGloballyPositioned { at = it.positionInRoot() }.drawWithCache {
        val r = min(round.toPx(), size.minDimension / 2)
        // The picture is a little larger than the glass, so the blur knows what is just outside.
        val pad = ceil(blur.toPx() * 2).toInt()
        if (back != null && Build.VERSION.SDK_INT >= 31) {
            val soft = RenderEffect.createBlurEffect(blur.toPx(), blur.toPx(), Shader.TileMode.CLAMP)
            lens.topLeft = IntOffset(-pad, -pad)
            if (Build.VERSION.SDK_INT >= 33) lens.renderEffect = bent(soft, size, pad, r, min(r, 22.dp.toPx()), bend.toPx()).asComposeRenderEffect()
            else {
                lens.renderEffect = soft.asComposeRenderEffect()
                lens.setRoundRectOutline(Offset(pad.toFloat(), pad.toFloat()), size, r)
                lens.clip = true
            }
        }
        // Only the newest can darken what is bright by itself; the others need more shade for light text.
        val shade = if (back == null) tint.copy(alpha = maxOf(tint.alpha, 0.94f)) else if (Build.VERSION.SDK_INT < 33) tint.copy(alpha = maxOf(tint.alpha, 0.74f)) else tint
        onDrawBehind {
            if (back != null) {
                lens.record(size = IntSize(ceil(size.width).toInt() + pad * 2, ceil(size.height).toInt() + pad * 2)) {
                    translate(back.at.x - at.x + pad, back.at.y - at.y + pad) { drawLayer(back.layer) }
                }
                drawLayer(lens)
            }
            drawRoundRect(shade, cornerRadius = CornerRadius(r))
            rim(r, lit)
        }
    }
}

/** Light on the edge: bright at the top left where it comes from, almost gone half way, a little again on the far side. */
fun DrawScope.rim(r: Float, lit: Float = 1f) {
    val s = 1.dp.toPx()
    drawRoundRect(Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.1f * lit), Color.White.copy(alpha = 0.03f * lit))), cornerRadius = CornerRadius(r))
    drawRoundRect(
        Brush.linearGradient(
            0f to Color.White.copy(alpha = 0.62f * lit), 0.32f to Color.White.copy(alpha = 0.14f * lit),
            0.66f to Color.White.copy(alpha = 0.08f * lit), 1f to Color.White.copy(alpha = 0.34f * lit),
            start = Offset.Zero, end = Offset(size.width, size.height),
        ),
        Offset(s / 2, s / 2), Size(size.width - s, size.height - s), CornerRadius(r - s / 2), style = Stroke(s),
    )
}

fun Modifier.rim(round: Dp, lit: Float = 1f) = drawWithContent { drawContent(); rim(min(round.toPx(), size.minDimension / 2), lit) }

/** The app's background: black, with the gold of the bolt and the blue of the icon shining in from the corners. */
fun Modifier.night() = drawBehind {
    drawRect(Color.Black)
    fun light(color: Color, x: Float, y: Float, r: Float) = drawRect(glow(color, Offset(x * size.width, y * size.height), r * size.width))
    light(Color(0x4DFF9A3D), -0.05f, -0.03f, 0.95f)
    light(Ink.blue.copy(alpha = 0.42f), 1.08f, 0.2f, 1.2f)
    light(Ink.blue.copy(alpha = 0.36f), -0.05f, 1.02f, 1.15f)
}

/** Light that fades out so softly that it has no edge. */
fun glow(color: Color, at: Offset, r: Float) = Brush.radialGradient(List(8) { i -> val left = 1 - i / 7f; color.copy(alpha = color.alpha * left * left) }, at, r)

/** Glass gives way a little when it is pressed. */
@Composable
fun Modifier.press(name: String? = null, role: Role = Role.Button, onClick: () -> Unit): Modifier {
    val touch = remember { MutableInteractionSource() }
    val down by touch.collectIsPressedAsState()
    val size by animateFloatAsState(if (down) 1.06f else 1f, spring(0.5f, Spring.StiffnessMedium))
    return graphicsLayer { scaleX = size; scaleY = size }.clickable(touch, null, onClickLabel = name, role = role, onClick = onClick)
}

@RequiresApi(33)
private fun bent(soft: RenderEffect, size: Size, pad: Int, radius: Float, depth: Float, bend: Float): RenderEffect {
    val shader = RuntimeShader(LENS)
    shader.setFloatUniform("size", size.width, size.height)
    shader.setFloatUniform("pad", pad.toFloat())
    shader.setFloatUniform("radius", radius)
    shader.setFloatUniform("depth", depth)
    shader.setFloatUniform("bend", bend)
    return RenderEffect.createChainEffect(RenderEffect.createRuntimeShaderEffect(shader, "content"), soft)
}

private const val LENS = """
uniform shader content;
uniform float2 size;
uniform float pad, radius, depth, bend;

// How far a point is from the rim: negative inside.
float rim(float2 p) {
    float2 q = abs(p) - size * 0.5 + radius;
    return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0))) - radius;
}

half4 main(float2 at) {
    float2 p = at - pad - size * 0.5;
    float d = rim(p);
    if (d > 1.0) return half4(0.0);
    float2 out_ = float2(rim(p + float2(1.0, 0.0)) - rim(p - float2(1.0, 0.0)), rim(p + float2(0.0, 1.0)) - rim(p - float2(0.0, 1.0)));
    out_ /= max(length(out_), 0.001);
    // Flat in the middle, round like a drop towards the rim. The colours part slightly there.
    float t = clamp(1.0 + d / depth, 0.0, 1.0);
    float2 pull = -out_ * (1.0 - sqrt(1.0 - t * t)) * bend;
    half3 c = half3(content.eval(at + pull * 0.9).r, content.eval(at + pull).g, content.eval(at + pull * 1.1).b);
    // Richer colours, and what is bright is held back so that light text stays readable on it.
    half light = dot(c, half3(0.2126, 0.7152, 0.0722));
    c = clamp(mix(half3(light), c, 1.45), 0.0, 1.0) / (1.0 + 1.5 * light);
    half a = half(clamp(0.5 - d, 0.0, 1.0));
    return half4(c * a, a);
}
"""
