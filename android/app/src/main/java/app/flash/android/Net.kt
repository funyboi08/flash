package app.flash.android

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject

data class Found(val id: String, val name: String, val host: String, val port: Int)

class Networks(context: Context) {
    private val cm = context.getSystemService(ConnectivityManager::class.java)

    @Suppress("DEPRECATION")
    private fun local(): List<Network> = cm.allNetworks.filter {
        val c = cm.getNetworkCapabilities(it) ?: return@filter false
        !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
            (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
    }

    /**
     * Wi-Fi first, by name: when a Wi-Fi has no internet, Android would otherwise send
     * everything over mobile data. Then null, the system's own choice, which covers a
     * computer that joined this phone's hotspot.
     */
    fun candidates(): List<Network?> = local() + null

    private fun interfaces() = runCatching {
        NetworkInterface.getNetworkInterfaces().toList().filter {
            it.isUp && !it.isLoopback && !it.isPointToPoint && !Regex("^(rmnet|ccmni|pdp|dummy|tun)").containsMatchIn(it.name)
        }
    }.getOrDefault(emptyList())

    fun myAddresses(): List<String> {
        val wifi = local().flatMap { cm.getLinkProperties(it)?.linkAddresses.orEmpty() }.map { it.address }
        val rest = interfaces().flatMap { it.inetAddresses.toList() }
        return (wifi + rest).filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress }.distinct()
    }

    /** The addresses around this phone's own on each local network, its own hotspot included. */
    fun neighbours(): List<Pair<Network?, String>> {
        val wifi = local().flatMap { n -> cm.getLinkProperties(n)?.linkAddresses.orEmpty().mapNotNull { a -> (a.address as? Inet4Address)?.hostAddress?.let { n to it } } }
        val taken = wifi.map { it.second }
        val own = interfaces().flatMap { it.inetAddresses.toList() }.filterIsInstance<Inet4Address>().filter { it.isSiteLocalAddress }
            .mapNotNull { it.hostAddress }.filter { it !in taken }.map { null to it }
        val mine = (wifi + own).map { it.second }.toSet()
        return (wifi + own).flatMap { (network, ip) -> (1..254).map { network to "${ip.substringBeforeLast('.')}.$it" } }
            .filter { it.second !in mine }.distinctBy { it.second }
    }

    /** Runs [block] whenever the phone joins a Wi-Fi, until cancelled. */
    suspend fun onJoin(block: () -> Unit) {
        val watcher = object : ConnectivityManager.NetworkCallback() { override fun onAvailable(network: Network) = block() }
        cm.registerNetworkCallback(NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), watcher)
        try { awaitCancellation() } finally { cm.unregisterNetworkCallback(watcher) }
    }

    fun shoutTargets(network: Network?): List<InetAddress> {
        val everyone = InetAddress.getByAddress(ByteArray(4) { -1 })
        if (network == null) return interfaces().flatMap { it.interfaceAddresses }.mapNotNull { it.broadcast } + everyone
        val link = cm.getLinkProperties(network) ?: return listOf(everyone)
        val subnets = link.linkAddresses.filter { it.address is Inet4Address && it.prefixLength in 8..30 }.map {
            val host = (1L shl (32 - it.prefixLength)) - 1
            val ip = it.address.address.fold(0L) { n, b -> n shl 8 or (b.toLong() and 255) } or host
            InetAddress.getByAddress(ByteArray(4) { i -> (ip shr (24 - 8 * i)).toByte() })
        }
        // The router's own address too: a Mac that shares its connection is the router.
        val routers = link.routes.mapNotNull { it.gateway as? Inet4Address }.filter { !it.isAnyLocalAddress }
        // Routers last: the emulator's network files a reply under the last address written to.
        return (subnets + everyone + routers).distinct()
    }
}

/** Asks "who is there?" on every local network until cancelled, [pause] milliseconds apart. */
suspend fun discover(networks: Networks, want: () -> String?, pause: () -> Long, onFound: (Found) -> Unit) = coroutineScope {
    while (true) {
        val question = JSONObject().put("flash", Protocol.VERSION).put("q", "find").apply { want()?.let { put("want", it) } }
        val bytes = question.toString().toByteArray()
        for (network in networks.candidates()) launch(Dispatchers.IO) { ask(networks, network, bytes, onFound) }
        delay(pause())
    }
}

private fun ask(networks: Networks, network: Network?, question: ByteArray, onFound: (Found) -> Unit) {
    try {
        DatagramSocket().use { s ->
            s.broadcast = true
            network?.bindSocket(s)
            val targets = networks.shoutTargets(network)
            val end = System.nanoTime() + 1_300_000_000
            // Wi-Fi drops broadcasts freely, so ask three times before the round is over.
            val again = ArrayDeque(listOf(0L, 200L, 550L).map { System.nanoTime() + it * 1_000_000 })
            val packet = DatagramPacket(ByteArray(1024), 1024)
            while (true) {
                if (again.isNotEmpty() && System.nanoTime() >= again.first()) {
                    again.removeFirst()
                    for (to in targets) runCatching { s.send(DatagramPacket(question, question.size, to, Protocol.DISCOVERY_PORT)) }
                }
                val left = (minOf(end, again.firstOrNull() ?: end) - System.nanoTime()) / 1_000_000
                if (System.nanoTime() >= end) return
                s.soTimeout = maxOf(1, left.toInt())
                packet.length = 1024
                try { s.receive(packet) } catch (_: SocketTimeoutException) { continue }
                val host = packet.address.hostAddress ?: continue
                try {
                    val m = JSONObject(String(packet.data, 0, packet.length))
                    val port = m.getInt("port")
                    if (m.getInt("flash") == Protocol.VERSION && port in 1..65535) {
                        onFound(Found(m.getString("id"), m.getString("name").take(60), host, port))
                    }
                } catch (_: JSONException) {}
            }
        }
    } catch (_: IOException) { // this network went away; the next round looks again
    }
}

/**
 * Knocks at every address next to this phone's own. Some Wi-Fi swallows questions asked of
 * everyone but still lets two devices talk, and this finds the computer there too.
 * Addresses where a computer has [likely] been before go first.
 */
suspend fun knock(networks: Networks, likely: List<String>, onOpen: (String) -> Unit) = coroutineScope {
    val gate = Semaphore(48)
    for ((network, host) in networks.neighbours().sortedByDescending { it.second in likely }) launch(Dispatchers.IO) {
        gate.withPermit {
            val open = runCatching {
                Socket().use { s -> network?.bindSocket(s); s.connect(InetSocketAddress(host, Protocol.PORT), 600) }
            }.isSuccess
            if (open) onOpen(host)
        }
    }
}

/** A computer that just started, woke up or changed address says "here I am". Waits for those. */
suspend fun listenForHere(onHere: (id: String, name: String?, host: String, port: Int) -> Unit) = withContext(Dispatchers.IO) {
    val socket = runCatching {
        DatagramSocket(null).apply { reuseAddress = true; bind(InetSocketAddress(Protocol.DISCOVERY_PORT)); soTimeout = 1000 }
    }.getOrNull() ?: return@withContext
    socket.use { s ->
        val packet = DatagramPacket(ByteArray(1024), 1024)
        while (isActive) {
            packet.length = 1024
            try { s.receive(packet) } catch (_: SocketTimeoutException) { continue } catch (_: IOException) { return@withContext }
            val host = packet.address.hostAddress ?: continue
            try {
                val m = JSONObject(String(packet.data, 0, packet.length))
                val port = m.getInt("port")
                if (m.optString("q") == "here" && m.getInt("flash") == Protocol.VERSION && port in 1..65535) {
                    onHere(m.getString("id"), m.optString("name").take(60).ifEmpty { null }, host, port)
                }
            } catch (_: JSONException) {}
        }
    }
}

/** One encrypted connection to the computer: JSON lines, and raw bytes for files. */
class Wire private constructor(private val raw: Socket, private val tls: SSLSocket, val fingerprint: String) : Closeable {
    private val input = BufferedInputStream(tls.inputStream, 8192)
    val output = tls.outputStream!!
    val host: String get() = raw.inetAddress.hostAddress.orEmpty()
    val port: Int get() = raw.port

    var timeout: Int
        get() = raw.soTimeout
        set(ms) { raw.soTimeout = ms }

    @Synchronized
    fun send(message: JSONObject) {
        output.write((message.toString() + "\n").toByteArray())
        output.flush()
    }

    /** The next message, or null once the computer hangs up. */
    fun receive(): JSONObject? {
        val line = ByteArrayOutputStream(256)
        while (true) {
            val b = input.read()
            if (b < 0) return null
            if (b == '\n'.code) break
            line.write(b)
            if (line.size() > 1024 * 1024) throw IOException("Message too long") // an offer carries a small picture
        }
        return try { JSONObject(line.toString("UTF-8")) } catch (e: JSONException) { throw IOException(e) }
    }

    /** Raw bytes of a file, straight after the message that announced it. */
    fun read(into: ByteArray, most: Int): Int = input.read(into, 0, most)

    /** Lets the card's movement overtake the file on the way out of the phone's Wi-Fi. */
    fun urgent() { runCatching { raw.trafficClass = 0xB8 } }

    override fun close() {
        // The plain socket first: it frees a thread that is stuck writing.
        runCatching { raw.close() }
        runCatching { tls.close() }
    }

    companion object {
        /**
         * @param pin the certificate this computer had when it was paired. Anything else
         *   answering at its address is refused before the phone says a word.
         */
        fun open(networks: List<Network?>, host: String, port: Int, pin: String?): Wire {
            var problem = IOException("No network")
            for (network in networks) {
                val raw = Socket()
                try {
                    network?.bindSocket(raw)
                    raw.connect(InetSocketAddress(host, port), 2500)
                    raw.tcpNoDelay = true
                    raw.soTimeout = 10_000
                    val trust = Pinned(pin)
                    val context = SSLContext.getInstance("TLSv1.3").apply { init(null, arrayOf(trust), SecureRandom()) }
                    val tls = context.socketFactory.createSocket(raw, host, port, true) as SSLSocket
                    tls.enabledProtocols = arrayOf("TLSv1.3")
                    tls.startHandshake()
                    return Wire(raw, tls, trust.seen ?: throw IOException("No certificate"))
                } catch (e: IOException) {
                    runCatching { raw.close() }
                    problem = e
                }
            }
            throw problem
        }
    }

    /** Flash has no certificate authority: the first pairing is trusted, then only that same certificate. */
    @SuppressLint("CustomX509TrustManager")
    private class Pinned(private val pin: String?) : X509TrustManager {
        var seen: String? = null
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            val hash = MessageDigest.getInstance("SHA-256").digest(chain[0].encoded).joinToString("") { "%02x".format(it) }
            if (pin != null && pin != hash) throw CertificateException("This is not the computer you paired with")
            seen = hash
        }
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException()
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
}

/** Runs [block] off the main thread and closes the wire the moment it ends or is cancelled. */
suspend fun <T> Wire.whileOpen(block: suspend kotlinx.coroutines.CoroutineScope.() -> T): T = withContext(Dispatchers.IO) {
    coroutineScope {
        launch { try { awaitCancellation() } finally { withContext(NonCancellable) { close() } } }
        try { block() } finally { coroutineContext.cancelChildren() }
    }
}
