package app.flash.android

import androidx.compose.animation.core.Animatable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import kotlin.math.abs

enum class Edge(val wire: String, val x: Int, val y: Int) {
    Left("left", -1, 0), Right("right", 1, 0), Top("top", 0, -1), Bottom("bottom", 0, 1)
}

/**
 * How far a carried card has got.
 * @param near  0..1, how close it is to leaving; lights up the computer's edge
 * @param out   0..1, how much of the card is already past the phone's edge
 * @param along 0..1, where along that edge it crosses
 */
data class Reach(val edge: Edge, val near: Float, val out: Float, val along: Float)

private fun smooth(v: Float): Float { val t = v.coerceIn(0f, 1f); return t * t * (3 - 2 * t) }

/** Where the finger's position puts the card, on a [w] by [h] screen with a card [card] wide. */
fun reach(finger: Offset, start: Offset, w: Float, h: Float, card: Float, current: Edge?): Reach {
    // Distance to each edge as a share of the screen, so tall screens don't favour the sides.
    val gap = mapOf(Edge.Left to finger.x / w, Edge.Right to 1 - finger.x / w, Edge.Top to finger.y / h, Edge.Bottom to 1 - finger.y / h)
    val closest = gap.minBy { it.value }.key
    // Hold on to the current edge near a corner, or the card would jump between two sides.
    val edge = if (current != null && gap.getValue(current) < gap.getValue(closest) + 0.07f) current else closest
    val d = gap.getValue(edge).coerceAtLeast(0f)
    // Lifting a card near an edge is not carrying it over. It counts once the hand has moved.
    val moved = smooth((finger - start).getDistance() / (w * 0.22f))
    val across = if (edge.x != 0) w else h
    val over = 0.5f - d * across / card + push(d)
    return Reach(
        edge, near = smooth((0.46f - d) / 0.4f) * moved, out = over.coerceIn(0f, 1f) * moved,
        along = (if (edge.x != 0) finger.y / h else finger.x / w).coerceIn(0f, 1f),
    )
}

/** A finger can't leave the glass, so the last stretch pushes the card further than the finger goes. */
private fun push(d: Float) = (1 - d / 0.14f).coerceIn(0f, 1f) * 0.28f

/** The card's centre: under the finger, or over the edge by exactly what the computer is showing. */
fun cardCenter(finger: Offset, r: Reach, w: Float, h: Float, card: Float): Offset {
    if (r.out <= 0f) return finger
    val beyond = card * (r.out - 0.5f)
    return when (r.edge) {
        Edge.Left -> Offset(minOf(finger.x, -beyond), finger.y)
        Edge.Right -> Offset(maxOf(finger.x, w + beyond), finger.y)
        Edge.Top -> Offset(finger.x, minOf(finger.y, -beyond))
        Edge.Bottom -> Offset(finger.x, maxOf(finger.y, h + beyond))
    }
}

/** Let go: is it sent, or does it go back on the shelf? [vx], [vy] in screen widths per second. */
fun isSent(r: Reach, vx: Float, vy: Float): Boolean {
    val toward = vx * r.edge.x + vy * r.edge.y
    val sideways = if (r.edge.x != 0) abs(vy) else abs(vx)
    if (toward < -0.8f) return false // being pulled back
    return r.out > 0.42f || (toward > 1.6f && toward > sideways && r.near > 0.05f)
}

class Carry(val item: ShelfItem, val home: Rect, val start: Offset) {
    var finger by mutableStateOf(start)
    var reach by mutableStateOf(Reach(Edge.Right, 0f, 0f, 0.5f))
    var xfer: String? = null
    var letGo by mutableStateOf(false)
    /** 0 on the shelf, 1 in the hand. */
    val lift = Animatable(0f)
    /** 0 in the hand, 1 gone over the edge. */
    val leave = Animatable(0f)
}
