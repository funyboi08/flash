package app.flash.android

import java.security.MessageDigest
import java.util.UUID
import kotlin.math.roundToInt

/** The parts both sides must agree on. The computer's half is desktop/src/net.js and server.js. */
object Protocol {
    const val VERSION = 1
    const val PORT = 48620
    const val DISCOVERY_PORT = 48621

    private fun checkDigit(five: String) =
        five.foldIndexed(7) { i, sum, c -> sum + (c - '0') * (if (i % 2 == 1) 1 else 3) } % 10

    /** The last two parts of the computer's address, or null when the code has a typo. */
    fun hostPart(code: String): Pair<Int, Int>? {
        if (code.length != 6 || code.any { it !in '0'..'9' }) return null
        val five = code.take(5)
        val n = five.toInt()
        if (n > 65535 || checkDigit(five) != code[5] - '0') return null
        return n / 256 to n % 256
    }

    /** Where a six-digit code could lead, given this phone's own addresses. */
    fun addressesFor(code: String, mine: List<String>): List<String> {
        val (c, d) = hostPart(code) ?: return emptyList()
        return mine.map { it.split('.').take(2).joinToString(".") + ".$c.$d" }.distinct()
    }

    fun parseAddress(text: String): Pair<String, Int>? {
        val m = Regex("""^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$""").matchEntire(text.trim()) ?: return null
        val host = m.groupValues[1]
        if (host.split('.').any { it.toInt() > 255 }) return null
        val port = m.groupValues[2].ifEmpty { "$PORT" }.toInt()
        return if (port in 1..65535) host to port else null
    }
}

/** What a computer says over Bluetooth, packed into a service UUID by beaconId in desktop/src/net.js. */
data class Beacon(val host: String, val port: Int, val idHash: Int, val open: Boolean) {
    companion object {
        /** "FLASH" followed by zeros, and which bits of a UUID that covers. */
        val PREFIX = UUID(0x464C415348000000, 0)
        val MASK = UUID(0xFFFFFFFFFFL shl 24, 0)

        fun from(uuid: UUID): Beacon? {
            val (a, b) = uuid.mostSignificantBits to uuid.leastSignificantBits
            if (a and MASK.mostSignificantBits != PREFIX.mostSignificantBits) return null
            val ip = ((a and 0xFFFF) shl 16) or (b ushr 48)
            val port = (b ushr 32 and 0xFFFF).toInt()
            if (port == 0) return null
            return Beacon((3 downTo 0).joinToString(".") { "${ip shr (8 * it) and 255}" }, port, b.toInt(), a shr 16 and 1 == 1L)
        }

        fun hashOf(id: String) = MessageDigest.getInstance("SHA-256").digest(id.toByteArray()).take(4).fold(0) { n, x -> n shl 8 or (x.toInt() and 255) }
    }
}

fun sizeText(bytes: Long): String {
    if (bytes < 1000) return "$bytes B"
    val units = listOf("KB", "MB", "GB", "TB")
    var n = bytes.toDouble()
    var i = -1
    do { n /= 1000; i++ } while (n >= 999.5 && i < 3)
    return if (n < 9.95 && i > 0) "${(n * 10).roundToInt() / 10.0} ${units[i]}" else "${n.roundToInt()} ${units[i]}"
}

fun secondsText(ms: Long) =
    if (ms < 9950) "${maxOf(1, (ms / 100.0).roundToInt()) / 10.0} s" else "${(ms / 1000.0).roundToInt()} s"
