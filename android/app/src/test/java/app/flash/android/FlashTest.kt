package app.flash.android

import androidx.compose.ui.geometry.Offset
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FlashTest {
    private val w = 1080f
    private val h = 2400f
    private val card = w * 0.83f
    private fun at(x: Float, y: Float, from: Offset = Offset(w / 2, h / 2), edge: Edge? = null) = reach(Offset(x, y), from, w, h, card, edge)

    @Test fun `codes match the computer's`() {
        // The same value is checked in desktop/test/server.test.js.
        assertEquals(listOf("10.2.100.28"), Protocol.addressesFor("256282", listOf("10.2.7.9")))
        assertEquals(listOf("10.2.100.28", "192.168.100.28"), Protocol.addressesFor("256282", listOf("10.2.7.9", "192.168.43.1")))
        for (typo in listOf("256283", "256182", "25628", "abcdef", "999999", "")) assertNull(typo, Protocol.hostPart(typo))
    }

    @Test fun `the computer's Bluetooth beacon is understood`() {
        // The same value is checked in desktop/test/send.test.js.
        val id = "b5a7c2de-0001-4000-8000-000000000001"
        assertEquals(Beacon("192.168.29.211", 48620, Beacon.hashOf(id), true), Beacon.from(UUID.fromString("464C4153-4801-C0A8-1DD3-BDECB12E5309")))
        assertEquals(false, Beacon.from(UUID.fromString("464C4153-4800-C0A8-1DD3-BDECB12E5309"))?.open)
        assertNull(Beacon.from(UUID.fromString("0000180F-0000-1000-8000-00805F9B34FB")))
    }

    @Test fun `a computer that moves keeps its old addresses`() {
        var c = Computer("i", "Mac", "p", "t", "10.0.0.1", 48620)
        for (host in listOf("192.168.29.211", "10.0.0.1", "10.0.0.1", "10.0.0.2")) c = c.at(host, 48620)
        assertEquals("10.0.0.2", c.host); assertEquals(listOf("10.0.0.1", "192.168.29.211"), c.before)
    }

    @Test fun `addresses are read strictly`() {
        assertEquals("10.2.100.28" to 48620, Protocol.parseAddress(" 10.2.100.28 "))
        assertEquals("10.2.100.28" to 5000, Protocol.parseAddress("10.2.100.28:5000"))
        for (bad in listOf("10.2.100", "10.2.100.256", "10.2.100.28:0", "10.2.100.28:99999", "example.com")) assertNull(bad, Protocol.parseAddress(bad))
    }

    @Test fun `sizes read like the computer's`() {
        assertEquals("13 MB", sizeText(13_000_000)); assertEquals("3.5 MB", sizeText(3_500_000))
        assertEquals("110 KB", sizeText(110_000)); assertEquals("1.0 MB", sizeText(999_900)); assertEquals("0 B", sizeText(0))
        assertEquals("0.4 s", secondsText(400)); assertEquals("0.1 s", secondsText(3)); assertEquals("12 s", secondsText(12_100))
    }

    @Test fun `lifting a card next to an edge does not start carrying it over`() {
        val start = Offset(200f, 500f)
        val r = reach(start, start, w, h, card, null)
        assertEquals(0f, r.out); assertEquals(0f, r.near); assertFalse(isSent(r, 0f, 0f))
    }

    @Test fun `carrying to each edge sends it there`() {
        for ((p, edge) in listOf(Offset(4f, 1200f) to Edge.Left, Offset(1076f, 1200f) to Edge.Right, Offset(540f, 4f) to Edge.Top, Offset(540f, 2396f) to Edge.Bottom)) {
            val r = at(p.x, p.y)
            assertEquals(edge, r.edge); assertTrue("$edge out ${r.out}", r.out > 0.7f); assertTrue(isSent(r, 0f, 0f))
        }
    }

    @Test fun `the phone hides exactly the part the computer shows`() {
        val r = at(1070f, 1200f)
        val c = cardCenter(Offset(1070f, 1200f), r, w, h, card)
        assertEquals(r.out, (c.x + card / 2 - w) / card, 0.01f)
    }

    @Test fun `a flick sends, a pull back does not`() {
        val r = at(800f, 1200f)
        assertTrue(r.out < 0.42f)
        assertFalse(isSent(r, 0.2f, 0f)); assertTrue(isSent(r, 3f, 0.4f)); assertFalse(isSent(r, 2f, 5f))
        assertFalse(isSent(at(1076f, 1200f), -2f, 0f))
    }

    @Test fun `it keeps to one edge near a corner`() {
        assertEquals(Edge.Right, at(1000f, 100f, edge = Edge.Right).edge)
        assertEquals(Edge.Top, at(700f, 10f, edge = Edge.Right).edge)
    }

    @Test fun `only a long wait on a slow link is worth a direct one`() {
        // The case that started it: 921 MB at 2.6 MB a second.
        assertTrue(Pace.tooSlow(900_000_000, 2_600_000))
        assertFalse(Pace.tooSlow(50_000_000, 2_600_000)) // over before the switch would be
        assertFalse(Pace.tooSlow(5_000_000_000, 40_000_000)) // already as fast as a direct link
        assertTrue(Pace.tooSlow(100_000_000, 0)) // stuck
    }

    @Test fun `the pace is that of the last few seconds`() {
        val p = Pace()
        for (i in 0L..3L) { p.add(i * 1000, i * 50_000_000); assertEquals(null, p.rate()) }
        for (i in 4L..9L) p.add(i * 1000, 150_000_000 + (i - 3) * 2_000_000)
        assertEquals(2_000_000L, p.rate())
        p.forget()
        assertEquals(null, p.rate())
    }

    @Test fun `a direct link's address does not push out the real ones`() {
        val home = Computer("id", "Mac", "pin", "token", "192.168.29.211", 48620, listOf("10.0.0.5"))
        val linked = home.at("192.168.49.23", 48620)
        assertEquals("192.168.49.23", linked.host)
        assertEquals(listOf("192.168.29.211", "10.0.0.5"), linked.before)
        val back = linked.at("192.168.29.211", 48620)
        assertEquals("192.168.29.211", back.host)
        assertEquals(listOf("10.0.0.5"), back.before)
        assertTrue(DirectLink.Open("s", "p", "192.168.49.1").leadsTo("192.168.49.23"))
        assertFalse(DirectLink.Open("s", "p", "192.168.49.1").leadsTo("192.168.29.211"))
    }

    @Test fun `asks only for what this Android version has, and never for the location`() {
        assertEquals(emptyList<String>(), Needs.list(30))
        assertEquals(listOf("android.permission.BLUETOOTH_SCAN"), Needs.list(31))
        assertEquals(3, Needs.list(33).size)
        for (sdk in 29..37) assertFalse(Needs.list(sdk).any { "LOCATION" in it })
    }
}
