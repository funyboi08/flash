package app.flash.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.net.wifi.p2p.WifiP2pConfig
import android.net.wifi.p2p.WifiP2pGroup
import android.net.wifi.p2p.WifiP2pManager
import android.os.Build
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom
import kotlin.coroutines.resume
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A Wi-Fi of the phone's own that only the computer joins, while a big file is on its way.
 * Through a router every byte crosses the air twice, at the pace of whichever device is
 * further from it. The computer's half is desktop/src/direct.js.
 */
class DirectLink(private val context: Context) {
    class Open(val ssid: String, val pass: String, val ip: String) {
        fun leadsTo(host: String) = host.substringBeforeLast('.') == ip.substringBeforeLast('.')
    }

    private val manager = context.getSystemService(WifiP2pManager::class.java)
    private var channel: WifiP2pManager.Channel? = null

    /** Before Android 13 this needed the location permission, which is too much to ask for. */
    val possible = Build.VERSION.SDK_INT >= 33 && manager != null && context.packageManager.hasSystemFeature(PackageManager.FEATURE_WIFI_DIRECT)
    val allowed get() = possible && context.checkSelfPermission(PERMISSION) == PackageManager.PERMISSION_GRANTED

    /** Null when this phone can't right now, for example while its hotspot is on. */
    suspend fun open(): Open? {
        if (!allowed) return null
        close()
        val pass = random(20)
        val ssid = "DIRECT-${random(2)}-Flash-${random(4)}" // a new name each time, so no device mixes up two of them
        // 5 GHz is several times faster. The other band still beats a distant router.
        for (band in listOf(WifiP2pConfig.GROUP_OWNER_BAND_5GHZ, WifiP2pConfig.GROUP_OWNER_BAND_AUTO)) {
            val config = WifiP2pConfig.Builder().setNetworkName(ssid).setPassphrase(pass).setGroupOperatingBand(band).build()
            if (!create(config)) { close(); delay(500); continue }
            val ip = withTimeoutOrNull(8000) {
                var ip: String? = null
                while (ip == null) { delay(200); ip = group()?.takeIf { it.isGroupOwner && it.networkName == ssid }?.`interface`?.let(::addressOf) }
                ip
            }
            if (ip != null) return Open(ssid, pass, ip)
            close()
        }
        return null
    }

    fun close() {
        val c = channel ?: return
        channel = null
        runCatching { manager.removeGroup(c, object : WifiP2pManager.ActionListener {
            override fun onSuccess() = c.close()
            override fun onFailure(reason: Int) = c.close()
        }) }
    }

    @SuppressLint("MissingPermission") // open() checks it
    private suspend fun create(config: WifiP2pConfig): Boolean {
        val c = manager.initialize(context, context.mainLooper, null) ?: return false
        channel = c
        return withTimeoutOrNull(6000) {
            suspendCancellableCoroutine { done ->
                manager.createGroup(c, config, object : WifiP2pManager.ActionListener {
                    override fun onSuccess() { if (done.isActive) done.resume(true) }
                    override fun onFailure(reason: Int) { if (done.isActive) done.resume(false) }
                })
            }
        } ?: false
    }

    @SuppressLint("MissingPermission")
    private suspend fun group(): WifiP2pGroup? {
        val c = channel ?: return null
        return withTimeoutOrNull(2000) { suspendCancellableCoroutine { done -> manager.requestGroupInfo(c) { if (done.isActive) done.resume(it) } } }
    }

    private fun addressOf(name: String) = runCatching {
        NetworkInterface.getByName(name)?.inetAddresses?.toList()?.firstNotNullOfOrNull { (it as? Inet4Address)?.hostAddress }
    }.getOrNull()

    private fun random(n: Int): String {
        val letters = ('a'..'z') + ('A'..'Z') + ('0'..'9')
        val dice = SecureRandom()
        return String(CharArray(n) { letters[dice.nextInt(letters.size)] })
    }

    companion object { const val PERMISSION = Manifest.permission.NEARBY_WIFI_DEVICES }
}

/** How fast files have been moving lately, and whether that is slow enough to do something about. */
class Pace {
    private val marks = ArrayDeque<Pair<Long, Long>>() // when, and how many bytes had moved by then

    fun add(now: Long, moved: Long) {
        marks.addLast(now to moved)
        while (marks.size > 5) marks.removeFirst()
    }

    /** Bytes per second over the last few seconds. Null until that means something. */
    fun rate(): Long? {
        if (marks.size < 5) return null
        val (from, to) = marks.first() to marks.last()
        return maxOf(1, (to.second - from.second) * 1000 / maxOf(1, to.first - from.first))
    }

    fun forget() = marks.clear()

    companion object {
        /** Changing Wi-Fi and back can cost fifteen seconds and the computer's internet, so only for long waits. */
        fun tooSlow(left: Long, rate: Long) = rate < 15_000_000 && left / maxOf(1, rate) > 45
    }
}
