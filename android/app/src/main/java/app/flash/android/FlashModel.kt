package app.flash.android

import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.net.wifi.WifiManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import java.io.FileInputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/** A computer that clicked Allow. */
data class Computer(
    val id: String, val name: String, val pin: String, val token: String, val host: String, val port: Int,
    /** Where else it has been, newest first. Home, work and a hotspot all give it a different address. */
    val before: List<String> = emptyList(),
) {
    fun at(newHost: String, newPort: Int) =
        if (newHost == host) copy(port = newPort) else copy(host = newHost, port = newPort,
            // A direct link's address leads nowhere afterwards, so it must not push out a real one.
            before = (listOf(host) + before).filter { it != newHost && !it.startsWith("192.168.49.") }.distinct().take(4))
}

sealed interface Pairing {
    data object Idle : Pairing
    data object Reaching : Pairing
    data class Waiting(val name: String) : Pairing
    data class Failed(val message: String) : Pairing
}

/** One file on its way, in either direction. */
private class Trip(val item: ShelfItem, val up: Boolean) {
    /** Bytes the other side has, or this phone has written. */
    @Volatile var done = 0L
    /** A card still in the hand must keep moving smoothly, so the Wi-Fi is left alone until it is let go. */
    val settled get() = !up || item.sending
}

data class Note(val text: String, val bad: Boolean = false)

class FlashModel(private val app: Application) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val prefs = app.getSharedPreferences("flash", Context.MODE_PRIVATE)
    private val networks = Networks(app)
    private val goodUntil = ConcurrentHashMap<String, Long>()
    private val asking = ConcurrentHashMap.newKeySet<String>()

    val found = mutableStateListOf<Found>()
    val items = mutableStateListOf<ShelfItem>()
    var known by mutableStateOf(loadKnown())
        private set
    var computer by mutableStateOf(known.find { it.id == prefs.getString("current", null) })
        private set
    var online by mutableStateOf(false)
        private set
    /** Only a phone that never had Flash is welcomed. */
    var welcome by mutableStateOf(known.isEmpty() && !prefs.getBoolean("welcomed", false))
        private set
    var pairing by mutableStateOf<Pairing>(Pairing.Idle)
        private set
    var note by mutableStateOf<Note?>(null)
    /** Goes up by one each time a computer says yes; the screen blooms white. */
    var blooms by mutableIntStateOf(0)
        private set

    /** Goes up by one each time a file from the computer is safely here. */
    var arrivals by mutableIntStateOf(0)
        private set
    /** Keep the link up while Flash is not on screen, so the computer can send at any time. */
    var stayReady by mutableStateOf(prefs.getBoolean("stay", true))
        private set
    private var front by mutableStateOf(false)

    private var control: Channel<JSONObject>? = null
    /** Something changed that makes it worth trying the computer again right now. */
    private val nudge = Channel<Unit>(Channel.CONFLATED)
    private val landings = HashMap<String, Job>()
    private var awake: Job? = null
    private var sleep: Job? = null
    private var pairJob: Job? = null
    private val uploads = HashMap<String, Job>()
    /** Files cancelled here, what to tell the computer about it, and until when. It may not be able to hear it at that moment. */
    private val cancelled = HashMap<String, Pair<JSONObject, Long>>()

    private val direct = DirectLink(app)
    private val trips = HashMap<String, Trip>()
    private val moved = AtomicLong()
    private val wires: MutableSet<Wire> = ConcurrentHashMap.newKeySet()
    /** What the computer's Flash can do beyond the basics: "resume", "direct". */
    @Volatile private var can = emptySet<String>()
    private var pacing: Job? = null
    private var directAnswers: Channel<String>? = null
    private var directFailures = 0
    /** Changing to or from the direct link, which should not take longer than it must. */
    private var switching = false
    /** The link the computer is moving to. Until it is there, the old way still answers for a moment and must not be taken. */
    @Volatile private var via: DirectLink.Open? = null
    private var viaSince = 0L
    /** A file is slow and only a permission stands in the way of doing something about it. */
    var wantsDirect by mutableStateOf(false)
        private set
    private val eager get() = front || switching

    private val me: JSONObject by lazy {
        val id = prefs.getString("phone", null) ?: UUID.randomUUID().toString().also { prefs.edit().putString("phone", it).apply() }
        val name = Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)
            ?: "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
        JSONObject().put("id", id).put("name", name).put("platform", "android")
    }

    init {
        scope.launch {
            val saved = withContext(Dispatchers.IO) { ShelfItem.listFrom(app.contentResolver, prefs.getString("shelf", null)) }
            items.addAll(saved)
            saved.forEach(::loadPicture)
        }
    }

    // ---------- staying connected ----------

    fun onForeground() {
        front = true
        sleep?.cancel()
        nudge.trySend(Unit)
        if (stayReady && computer != null) LinkService.start(app)
        if (awake?.isActive == true) return
        awake = scope.launch {
            launch { snapshotFlow { online }.collectLatest { if (!it) look() } }
            launch { snapshotFlow { online to computer }.collectLatest { LinkService.refresh(app, this@FlashModel) } }
            launch { networks.onJoin { nudge.trySend(Unit) } }
            launch {
                while (true) {
                    delay(1000)
                    val now = SystemClock.elapsedRealtime()
                    found.removeAll { (goodUntil[it.id] ?: 0) < now && !online }
                }
            }
            snapshotFlow { computer?.id }.collectLatest { id ->
                online = false
                var misses = 0
                while (id != null && computer?.id == id) {
                    misses = if (talk()) 0 else misses + 1
                    online = false
                    // Eager while someone is watching, patient (and easy on the battery) in a pocket.
                    withTimeoutOrNull(if (eager || misses == 0) 700L else minOf(60_000L, 2000L shl minOf(misses, 5))) { nudge.receive() }
                }
            }
        }
    }

    /** Picking a photo also leaves the app for a moment, so wait before hanging up. */
    fun onBackground() {
        front = false
        if (stayReady && computer != null) return
        sleep = scope.launch {
            delay(20_000)
            while (uploads.values.any { it.isActive } || landings.values.any { it.isActive } || courier?.isActive == true) delay(1000)
            awake?.cancel()
            online = false
        }
    }

    fun stayReady(yes: Boolean) {
        stayReady = yes
        prefs.edit().putBoolean("stay", yes).apply()
        if (yes && computer != null) LinkService.start(app) else LinkService.stop(app)
        if (!yes && !front) onBackground()
    }

    // ---------- finding the computer ----------

    /** Every way there is to find a computer, side by side, until one of them gets through. */
    private suspend fun look() = coroutineScope {
        launch { discover(networks, { computer?.id }, { if (eager) 1500 else 30_000 }) { f -> launch { heard(f, 6000) } } }
        launch {
            listenForHere { id, name, host, port ->
                val known = name ?: known.find { it.id == id }?.name
                if (known != null) launch { heard(Found(id, known, host, port), 8000) } else launch { ask(host, port) }
            }
        }
        launch {
            delay(800)
            while (true) {
                knock(networks, known.flatMap { it.before + it.host }) { host -> launch { ask(host, Protocol.PORT) } }
                delay(if (switching) 4000 else if (front) 10_000 else 180_000)
            }
        }
        launch {
            snapshotFlow { front }.collectLatest { watching ->
                if (watching) Nearby.listen(app) { b ->
                    val known = known.find { Beacon.hashOf(it.id) == b.idHash }
                    if (known != null) launch { heard(Found(known.id, known.name, b.host, b.port), 15_000) }
                    else if (b.open) launch { ask(b.host, b.port) }
                }
            }
        }
    }

    /** Something answers at this address. Asks it who it is. */
    private suspend fun ask(host: String, port: Int) {
        if (!asking.add(host)) return
        try {
            val reply = withContext(Dispatchers.IO) {
                Wire.open(networks.candidates(), host, port, null).use { it.send(hello(null)); it.receive() }
            }
            val id = reply?.optString("id").orEmpty()
            if (id.isNotEmpty()) heard(Found(id, reply!!.optString("name").take(60).ifEmpty { "Computer" }, host, port), 25_000)
        } catch (_: IOException) {
        } finally { asking.remove(host) }
    }

    private fun heard(f: Found, good: Long) {
        if (f.id == computer?.id && via?.leadsTo(f.host) == false) {
            if (SystemClock.elapsedRealtime() - viaSince < 8000) return
            via = null // it is back on the usual Wi-Fi, so the direct link didn't work out
        }
        goodUntil.merge(f.id, SystemClock.elapsedRealtime() + good, ::maxOf)
        val i = found.indexOfFirst { it.id == f.id }
        if (i < 0) found.add(f) else if (found[i] != f) found[i] = f
        if (f.id == computer?.id && !online && !connecting) nudge.trySend(Unit)
    }

    private fun hello(token: String?) = JSONObject().put("t", "hello").put("v", Protocol.VERSION).put("phone", me)
        .put("can", JSONArray(listOf("get")))
        .apply { token?.let { put("token", it) } }

    /** Tries everywhere the computer might be at once. The first to answer with the right certificate wins. */
    private suspend fun openTo(c: Computer): Wire {
        val seen = found.find { it.id == c.id }
        val places = if (online) listOf(c.host to c.port)
        else (listOfNotNull(seen?.let { it.host to it.port }, c.host to c.port) + c.before.map { it to c.port }).distinct()
            .filter { via?.leadsTo(it.first) != false }
        val tries = places.flatMap { p -> networks.candidates().map { it to p } }
        val results = Channel<Result<Wire>>(Channel.UNLIMITED) { it.getOrNull()?.close() }
        for ((network, place) in tries) scope.launch(Dispatchers.IO) {
            val r = runCatching { Wire.open(listOf(network), place.first, place.second, c.pin) }
            if (results.trySend(r).isFailure) r.getOrNull()?.close()
        }
        try {
            repeat(tries.size) { results.receive().getOrNull()?.let { return it } }
            throw IOException("Not reachable")
        } finally { results.cancel() }
    }

    private var connecting = false

    /** The live link: carries the card's movement and keeps the green dot honest. True if it was up. */
    private suspend fun talk(): Boolean {
        val c = computer ?: return false
        var worked = false
        try {
            connecting = true
            val wire = try { openTo(c) } finally { connecting = false }
            wire.using {
                wire.urgent()
                wire.send(hello(c.token))
                val reply = wire.receive() ?: return@using
                if (!reply.optBoolean("paired")) return@using withContext(Dispatchers.Main) { forgotten(c) }
                wire.send(JSONObject().put("t", "control"))
                val out = Channel<JSONObject>(256)
                withContext(Dispatchers.Main) {
                    remember(c.copy(name = reply.optString("name", c.name)).at(wire.host, wire.port))
                    can = reply.optJSONArray("can")?.let { a -> (0 until a.length()).map(a::getString).toSet() }.orEmpty()
                    control = out
                    cancelled.values.removeAll { (_, until) -> until < SystemClock.elapsedRealtime() }
                    for ((message) in cancelled.values) out.trySend(message)
                    // Cards let go while the computer could not hear it.
                    if ("resume" in can) for ((xfer, t) in trips) if (t.up && t.item.sending) out.trySend(JSONObject().put("t", "dropped").put("xfer", xfer))
                    online = true
                    worked = true
                    // Files still going to where it was before will not get there.
                    if ("resume" in can) wires.toList().filter { it.host != wire.host }.let { old -> launch(Dispatchers.IO) { old.forEach { it.close() } } }
                }
                launch { for (m in out) try { wire.send(m) } catch (_: IOException) { wire.close() } }
                launch {
                    // In the background the computer does the asking, about once a minute.
                    snapshotFlow { front }.collectLatest {
                        if (it) while (true) { out.send(JSONObject().put("t", "ping")); delay(8000) } else out.send(JSONObject().put("t", "quiet"))
                    }
                }
                while (true) {
                    wire.timeout = if (front) 20_000 else 150_000
                    val m = wire.receive() ?: break
                    when (m.optString("t")) {
                        "ping" -> out.trySend(JSONObject().put("t", "pong"))
                        "offer" -> withContext(Dispatchers.Main) { land(m, c.name) }
                        "direct" -> directAnswers?.trySend(m.optString("go"))
                        "withdraw" -> withContext(Dispatchers.Main) {
                            val name = items.find { it.arriving && it.xfer == m.optString("xfer") }?.name
                            landings.remove(m.optString("xfer"))?.let { it.cancel(); note = Note("${c.name} stopped sending ${name ?: "a file"}.") }
                        }
                        "forgotten" -> { withContext(Dispatchers.Main) { forgotten(c) }; break }
                    }
                }
            }
        } catch (_: IOException) {
        } finally {
            control = null
        }
        return worked
    }

    private fun forgotten(c: Computer) {
        forget(c)
        note = Note("${c.name} no longer knows this phone. Connect again.", bad = true)
    }

    // ---------- pairing ----------

    fun connect(target: Found) {
        known.find { it.id == target.id }?.let { return choose(it.at(target.host, target.port)) }
        pair { Wire.open(networks.candidates(), target.host, target.port, null) }
    }

    /** What was typed: six digits from the computer's window, or its address. */
    fun connectTo(text: String): Boolean {
        val typed = text.filterNot { it == ' ' }
        val address = Protocol.parseAddress(typed)
        val places = if (address != null) listOf(address)
        else Protocol.addressesFor(typed, networks.myAddresses()).map { it to Protocol.PORT }
        if (places.isEmpty()) return false
        pair {
            var problem: IOException? = null
            for ((host, port) in places) {
                try { return@pair Wire.open(networks.candidates(), host, port, null) } catch (e: IOException) { problem = e }
            }
            throw problem!!
        }
        return true
    }

    private fun pair(open: () -> Wire) {
        pairJob?.cancel()
        pairing = Pairing.Reaching
        pairJob = scope.launch {
            pairing = try {
                val wire = withContext(Dispatchers.IO) { open() }
                wire.whileOpen { ask(wire) }
            } catch (_: IOException) {
                Pairing.Failed("Couldn’t reach the computer. Check that both are on the same Wi‑Fi and Flash is open there.")
            }
        }
    }

    private suspend fun ask(wire: Wire): Pairing {
        wire.send(hello(null))
        val reply = wire.receive() ?: throw IOException()
        if (reply.optString("t") == "error") return Pairing.Failed(reply.optString("message"))
        val name = reply.optString("name").ifEmpty { "your computer" }
        // A computer that already said yes, just somewhere else. No need to ask it again.
        val friend = known.find { it.id == reply.optString("id") && it.pin == wire.fingerprint }
        if (friend != null) {
            withContext(Dispatchers.Main) { choose(friend.at(wire.host, wire.port)); nudge.trySend(Unit) }
            return Pairing.Idle
        }
        wire.send(JSONObject().put("t", "pair"))
        withContext(Dispatchers.Main) { pairing = Pairing.Waiting(name) }
        wire.timeout = 110_000
        val answer = wire.receive() ?: throw IOException()
        if (answer.optString("t") != "paired") {
            return Pairing.Failed(when (answer.optString("reason")) {
                "busy" -> "$name is already answering another phone. Try again in a moment."
                "wait" -> "Wait a few seconds, then try again."
                else -> "$name didn’t allow this phone."
            })
        }
        withContext(Dispatchers.Main) {
            blooms++
            choose(Computer(reply.getString("id"), name, wire.fingerprint, answer.getString("token"), wire.host, wire.port))
        }
        return Pairing.Idle
    }

    fun stopPairing() {
        pairJob?.cancel()
        pairing = Pairing.Idle
    }

    fun choose(c: Computer?) {
        if (c != null) remember(c)
        computer = c
        prefs.edit().putString("current", c?.id).apply()
        if (c == null) LinkService.stop(app) else if (stayReady && front) LinkService.start(app)
    }

    fun forget(c: Computer) {
        known = known.filter { it.id != c.id }
        saveKnown()
        if (computer?.id == c.id) choose(null)
    }

    private fun remember(c: Computer) {
        known = listOf(c) + known.filter { it.id != c.id }
        if (computer?.id == c.id) computer = c
        saveKnown()
    }

    private fun loadKnown(): List<Computer> = runCatching {
        val list = JSONArray(prefs.getString("known", "[]"))
        (0 until list.length()).map { list.getJSONObject(it) }.map {
            Computer(it.getString("id"), it.getString("name"), it.getString("pin"), it.getString("token"), it.getString("host"), it.getInt("port"),
                it.optJSONArray("before")?.let { b -> (0 until b.length()).map(b::getString) }.orEmpty())
        }
    }.getOrDefault(emptyList())

    private fun saveKnown() = prefs.edit().putString("known", JSONArray(known.map {
        JSONObject().put("id", it.id).put("name", it.name).put("pin", it.pin).put("token", it.token).put("host", it.host).put("port", it.port).put("before", JSONArray(it.before))
    }).toString()).apply()

    // ---------- the shelf ----------

    fun add(uris: List<Uri>) { scope.launch { put(uris) } }

    private suspend fun put(uris: List<Uri>): List<ShelfItem> {
        val new = withContext(Dispatchers.IO) { uris.map { ShelfItem.from(app.contentResolver, it) } }
        val good = new.filterNotNull()
        items.addAll(0, good)
        saveShelf()
        good.forEach(::loadPicture)
        if (null in new) note = Note("Some files couldn’t be opened.", bad = true)
        return good
    }

    private fun loadPicture(item: ShelfItem) {
        item.loading = scope.launch(Dispatchers.IO) { item.loadPicture(app.contentResolver) }
    }

    fun remove(item: ShelfItem) { items.remove(item); saveShelf() }
    fun clear() { items.removeAll { !it.busy }; saveShelf() }
    private fun saveShelf() = prefs.edit().putString("shelf", ShelfItem.listToJson(items)).apply()

    // ---------- shared from other apps ----------

    /** Shared files that still have to go, in their order. */
    private val waiting = ArrayDeque<ShelfItem>()
    private var courier: Job? = null

    /** From the share menu of the gallery or any other app: onto the shelf and straight on to the computer. */
    fun share(uris: List<Uri>) {
        if (uris.isEmpty()) { note = Note("Flash sends photos, videos and files. There was no file in this.", bad = true); return }
        scope.launch {
            waiting.addAll(put(uris))
            if (courier?.isActive != true) courier = scope.launch { deliver() }
        }
    }

    /** One file after the other, so that many photos don't get in each other's way. */
    private suspend fun deliver() {
        var sent = 0
        var failed = 0
        while (true) {
            val item = waiting.firstOrNull() ?: break
            if (item in items && !item.busy) {
                if (!online && !reached()) { waiting.clear(); return }
                withTimeoutOrNull(1500) { item.loading?.join() } // the card on the computer shows its picture
                val xfer = throwOver(item, alone = sent == 0 && waiting.size == 1) ?: continue // just lost the connection
                uploads[xfer]?.join()
                if (item !in items) sent++ else if (waiting.isNotEmpty()) failed++ // stopping them empties the queue
            }
            waiting.remove(item)
        }
        val name = computer?.name ?: "your computer"
        if (failed > 0 && sent + failed > 1) note = Note("$sent of ${sent + failed} files landed on $name. The others are still on your shelf.", bad = true)
        else if (sent > 1) note = Note("$sent files landed on $name")
    }

    /** Waits for the computer, longer when it still has to be paired. Without it the files stay on the shelf. */
    private suspend fun reached(): Boolean {
        val pairing = computer == null
        if (pairing) note = Note("Connect your computer first. Then your files are sent.")
        val there = withTimeoutOrNull(if (pairing) 600_000L else 45_000L) { snapshotFlow { online }.first { it } } != null
        if (!there) note = Note("${computer?.name ?: "Your computer"} can’t be reached. Your files are waiting on the shelf.", bad = true)
        return there
    }

    // ---------- carrying and sending ----------

    /** The card is off the shelf. Its bytes start travelling now, so a drop feels instant. [alone]: not one of many, so say when it is there. */
    fun lift(item: ShelfItem, alone: Boolean = true): String? {
        val c = computer
        if (!online || c == null || item.busy) return null
        val xfer = UUID.randomUUID().toString()
        val card = JSONObject().put("name", item.name).put("size", item.size).put("video", item.isVideo).put("aspect", 1)
        item.thumb?.let { card.put("thumb", it) }
        tell(JSONObject().put("t", "carry").put("phase", "start").put("xfer", xfer).put("card", card))
        item.progress = 0f
        item.xfer = xfer
        uploads[xfer] = scope.launch { stayingAwake {
            // Timed until the computer has every byte, not until you let go of the card.
            var took = 0L
            val problem = try { upload(item, xfer, c) { took = it } } catch (e: IOException) { e.message?.takeIf { e is SendProblem } ?: "The connection dropped." }
            uploads.remove(xfer)
            if (problem == null) {
                items.remove(item)
                saveShelf()
                if (alone) note = Note("Landed on ${c.name} · ${sizeText(item.size)} in ${secondsText(took)}")
            } else {
                note = Note("${item.name} didn’t make it. $problem", bad = true)
            }
            item.sending = false
        } }
        return xfer
    }

    fun move(xfer: String, r: Reach) = tell(carry("move", xfer, r))

    fun drop(item: ShelfItem, xfer: String, r: Reach, speed: Float) {
        if (uploads[xfer]?.isActive != true) return // it already failed, and said so
        item.sending = true
        tell(carry("drop", xfer, r).put("speed", speed.toDouble()))
    }

    fun putBack(xfer: String) {
        tellCancelled(xfer, JSONObject().put("t", "carry").put("phase", "cancel").put("xfer", xfer))
        uploads.remove(xfer)?.cancel()
    }

    /** Stops a file that is on its way, in either direction. What was across of it is thrown away; the original stays where it is. */
    fun cancel(item: ShelfItem) {
        val xfer = item.xfer ?: return
        if (item.sending) {
            val rest = if (waiting.firstOrNull() === item) waiting.size - 1 else 0
            if (rest > 0) waiting.clear() // shared together, stopped together
            putBack(xfer)
            item.sending = false
            note = Note(if (rest > 0) "Stopped sending. The files are still on your shelf." else "Stopped sending ${item.name}.")
        } else if (item.arriving) {
            tellCancelled(xfer, JSONObject().put("t", "refused").put("xfer", xfer).put("message", "It was cancelled on the phone."))
            landings[xfer]?.cancel()
            note = Note("Stopped receiving ${item.name}.")
        }
    }

    private fun tellCancelled(xfer: String, message: JSONObject) {
        val now = SystemClock.elapsedRealtime()
        cancelled.values.removeAll { (_, until) -> until < now }
        cancelled[xfer] = message to now + 120_000 // the computer waits 90 seconds for a lost file
        tell(message)
    }

    /** For anyone who would rather tap than carry. */
    fun send(item: ShelfItem) { throwOver(item) ?: notConnected() }

    private fun throwOver(item: ShelfItem, alone: Boolean = true): String? {
        val xfer = lift(item, alone) ?: return null
        val r = Reach(Edge.Right, 1f, 0.5f, 0.5f)
        move(xfer, r)
        drop(item, xfer, r, 2.5f)
        return xfer
    }

    fun notConnected() { note = Note("Not connected to ${computer?.name ?: "a computer"} yet.", bad = true) }

    private fun carry(phase: String, xfer: String, r: Reach) = JSONObject().put("t", "carry").put("phase", phase)
        .put("xfer", xfer).put("edge", r.edge.wire).put("near", r.near.toDouble()).put("out", r.out.toDouble()).put("along", r.along.toDouble())
        .put("at", SystemClock.uptimeMillis()) // Wi-Fi delivers in clumps; this lets the computer even them out

    private fun tell(m: JSONObject) { control?.trySend(m) }

    private class SendProblem(message: String) : IOException(message)

    /** Sends the whole file. Returns null once the computer has saved it, or what went wrong. */
    private suspend fun upload(item: ShelfItem, xfer: String, c: Computer, onArrived: (Long) -> Unit): String? {
        val (stream, size) = try { withContext(Dispatchers.IO) { item.open(app) } } catch (e: CancellationException) { throw e } catch (_: Exception) {
            throw SendProblem("The file can’t be opened any more.")
        }
        val started = SystemClock.elapsedRealtime()
        return stream.use {
            travelling(xfer, Trip(item, up = true)) { trip ->
                persist(trip, c) { openTo(latest(c)).using { wire -> sendOver(wire, item, xfer, c, trip, stream, size) { onArrived(SystemClock.elapsedRealtime() - started) } } }
            }
        }
    }

    /** Sends the file, or the rest of it, over one connection. */
    private suspend fun sendOver(wire: Wire, item: ShelfItem, xfer: String, c: Computer, trip: Trip, stream: FileInputStream, size: Long, onArrived: () -> Unit): String? = coroutineScope {
        wire.timeout = 0 // the card may be held for as long as you like
        // If the live link stays down, this one is dead too: give up instead of waiting forever.
        val watch = launch { snapshotFlow { online }.collectLatest { if (!it) { delay(10_000); wire.close() } } }
        val resumes = "resume" in can
        val have = CompletableDeferred<Long>()
        val outcome = async {
            try {
                var end: String? = "" // "" while it is not over
                while (end == "") {
                    val m = wire.receive() ?: throw IOException()
                    when (m.optString("t")) {
                        "have" -> have.complete(m.optLong("got"))
                        "received" -> onArrived()
                        "saved" -> end = null
                        "error" -> end = m.optString("message").ifEmpty { "The computer refused it." }
                    }
                }
                end
            } catch (e: IOException) { have.completeExceptionally(e); throw e }
        }
        try {
            wire.send(hello(c.token))
            wire.send(JSONObject().put("t", "file").put("xfer", xfer).put("name", item.name).put("size", size).apply {
                if (resumes) put("resume", true).put("dropped", item.sending)
            })
            var sent = if (resumes) withTimeoutOrNull(15_000) { have.await() } ?: throw IOException() else 0L
            if (sent > size) throw SendProblem("It changed while it was being sent.")
            stream.channel.position(sent)
            trip.done = sent
            val buffer = ByteArray(256 * 1024)
            var told = 0L
            while (sent < size && !outcome.isCompleted) { // the computer may stop it half way
                val n = stream.read(buffer, 0, minOf(buffer.size.toLong(), size - sent).toInt())
                // Check the end before the last piece goes out, so a file that changed is never saved cut short.
                if (n < 0 || (sent + n == size && stream.read() >= 0)) throw SendProblem("It changed while it was being sent.")
                wire.output.write(buffer, 0, n)
                sent += n
                trip.done = sent
                moved.addAndGet(n.toLong())
                val now = SystemClock.elapsedRealtime()
                if (now - told > 100) { told = now; item.progress = sent.toFloat() / size }
            }
            wire.output.flush()
            if (sent == size) item.progress = 1f
        } catch (e: IOException) {
            if (e is SendProblem) throw e
            // The computer usually says why before it hangs up.
            val why = withTimeoutOrNull(1500) { outcome.await() ?: "" } ?: throw e
            watch.cancel()
            return@coroutineScope why.ifEmpty { null }
        }
        outcome.await().also { watch.cancel() }
    }

    // ---------- long files ----------

    /** [whileOpen], on the list of connections to hang up when the computer changes Wi-Fi. */
    private suspend fun <T> Wire.using(block: suspend CoroutineScope.(Wire) -> T): T {
        wires += this
        if (via?.leadsTo(host) == false) { wires -= this; close(); throw IOException("Too late for this one") }
        try { return whileOpen { block(this@using) } } finally { wires -= this }
    }

    private fun latest(c: Computer) = computer?.takeIf { it.id == c.id } ?: c

    private suspend fun <T> travelling(xfer: String, trip: Trip, block: suspend (Trip) -> T): T {
        trips[xfer] = trip
        watchPace()
        try { return block(trip) } finally { trips.remove(xfer) }
    }

    /** Runs [attempt] again after a lost connection, for as long as the file gets further or the computer may still come back. */
    private suspend fun <T> persist(trip: Trip, c: Computer, attempt: suspend () -> T): T {
        var alive = SystemClock.elapsedRealtime()
        while (true) {
            val before = trip.done
            try { return attempt() } catch (e: IOException) {
                if (e is SendProblem || "resume" !in can || known.none { it.id == c.id }) throw e
            }
            val now = SystemClock.elapsedRealtime()
            if (trip.done > before) alive = now
            if (now - alive > 80_000) throw IOException("Gone") // the computer keeps its half for 90 seconds
            delay(400)
            withTimeoutOrNull(10_000) { snapshotFlow { online }.first { it } }
        }
    }

    /** While files travel, watches whether they would be better off on a direct link. */
    private fun watchPace() {
        if (pacing?.isActive == true) return
        pacing = scope.launch {
            val pace = Pace()
            while (trips.isNotEmpty()) {
                delay(1000)
                pace.add(SystemClock.elapsedRealtime(), moved.get())
                val rate = pace.rate() ?: continue
                val left = trips.values.sumOf { it.item.size - it.done }
                if (!online || trips.values.any { !it.settled } || !Pace.tooSlow(left, rate)) continue
                if (!direct.possible || "direct" !in can || directFailures >= 2) return@launch
                if (!direct.allowed) {
                    if (!shouldAsk(DirectLink.PERMISSION)) return@launch
                    wantsDirect = true
                    continue
                }
                wantsDirect = false
                goDirect(left / rate)
                return@launch
            }
        }.also { it.invokeOnCompletion { wantsDirect = false } }
    }

    /** The computer is on its way back to the usual Wi-Fi. Looks for it eagerly, even with the screen off. */
    private fun findAgain() = scope.launch {
        switching = true
        withTimeoutOrNull(5000) { snapshotFlow { online }.first { !it } }
        withTimeoutOrNull(40_000) { snapshotFlow { online }.first { it } }
        switching = false
    }

    /** Moves the computer to a Wi-Fi of this phone's own until the files are across. If any of it fails they go on as before. */
    private suspend fun goDirect(seconds: Long) {
        val answers = Channel<String>(4)
        directAnswers = answers
        try {
            tell(JSONObject().put("t", "direct").put("want", true).put("seconds", seconds).put("name", trips.values.maxByOrNull { it.item.size }?.item?.name))
            if (withTimeoutOrNull(45_000) { answers.receive() } != "ready" || trips.isEmpty()) return
            val link = direct.open() ?: run { directFailures++; return }
            if (trips.isEmpty()) return // cancelled meanwhile
            tell(JSONObject().put("t", "direct").put("ssid", link.ssid).put("pass", link.pass).put("ip", link.ip))
            if (withTimeoutOrNull(30_000) { answers.receive() } != "leaving") { directFailures++; return }
            switching = true
            viaSince = SystemClock.elapsedRealtime()
            via = link
            note = Note("Switching to a direct link…")
            // Every connection is about to go dead without a word. Hang up first, so nothing waits on one.
            withContext(Dispatchers.IO) { wires.toList().forEach { it.close() } }
            withTimeoutOrNull(5000) { snapshotFlow { online }.first { !it } }
            withTimeoutOrNull(30_000) { snapshotFlow { online }.first { it } }
            via = null
            switching = false
            if (!online || computer?.let { link.leadsTo(it.host) } != true) {
                directFailures++
                note = Note("The direct link didn’t work. Your files go on over the usual Wi‑Fi.")
                if (!online) findAgain()
                return
            }
            directFailures = 0
            note = Note("Linked directly. This goes faster now.")
            var idle = 0
            var gone = 0
            while (idle < 4) { // more files may follow
                delay(1000)
                idle = if (trips.isEmpty()) idle + 1 else 0
                gone = if (online) 0 else gone + 1
                // Out of reach: the computer has gone back to the usual Wi-Fi, so the files do too.
                if (gone > 20 || online && computer?.let { link.leadsTo(it.host) } != true) return
            }
            tell(JSONObject().put("t", "direct").put("go", "done"))
            delay(500)
            wires.toList().filter { link.leadsTo(it.host) }.let { withContext(Dispatchers.IO) { it.forEach { w -> w.close() } } }
            findAgain()
        } catch (e: CancellationException) {
            switching = false
            via = null
            throw e
        } finally {
            directAnswers = null
            direct.close()
        }
    }

    // ---------- files from the computer ----------

    /** Fetches a file the computer offers and puts it with the phone's own photos, videos or downloads. */
    private fun land(offer: JSONObject, from: String) {
        val xfer = offer.optString("xfer")
        val name = offer.optString("name").substringAfterLast('/').ifEmpty { "File" }
        val size = offer.optLong("size", -1)
        if (size < 0 || xfer in landings) return
        cancelled[xfer]?.let { return tell(it.first) } // offered again because the computer had not heard
        landings[xfer] = scope.launch { stayingAwake {
            var landing: Landing? = null
            var item: ShelfItem? = null
            var safe = false
            try {
                if (Environment.getExternalStorageDirectory().usableSpace < size + 50_000_000) throw SendProblem("The phone is out of space.")
                landing = withContext(Dispatchers.IO) { try { Landing.create(app.contentResolver, name) } catch (_: IOException) { throw SendProblem("The phone could not save it.") } }
                item = ShelfItem(landing.uri, name, size, landing.mime, System.currentTimeMillis(), from).apply {
                    this.xfer = xfer
                    arriving = true
                    offer.optString("thumb").ifEmpty { null }?.let { t -> scope.launch(Dispatchers.IO) { borrowPicture(t) } }
                }
                items.add(0, item)
                travelling(xfer, Trip(item, up = false)) { fetch(xfer, size, landing, item, it) }
                safe = true
                item.arriving = false
                saveShelf()
                loadPicture(item)
                arrivals++
                if (front) note = Note("$name landed from $from") else LinkService.arrived(app, item)
            } catch (e: IOException) {
                val why = if (e is SendProblem) e.message!! else "The connection dropped."
                if (e is SendProblem) tell(JSONObject().put("t", "refused").put("xfer", xfer).put("message", why))
                note = Note("$name didn’t make it. $why", bad = true)
            } finally {
                landings.remove(xfer)
                if (!safe) { items.remove(item); landing?.let { l -> scope.launch(Dispatchers.IO) { l.discard() } } }
            }
        } }
    }

    private suspend fun fetch(xfer: String, size: Long, landing: Landing, item: ShelfItem, trip: Trip) {
        val c = computer ?: throw IOException()
        val out = withContext(Dispatchers.IO) { try { ParcelFileDescriptor.AutoCloseOutputStream(landing.open()) } catch (_: SecurityException) { throw SendProblem("The phone could not save it.") } }
        var got = 0L
        var saved = false
        var refusals = 0
        out.use {
            persist(trip, c) { openTo(latest(c)).using { wire ->
                wire.timeout = 30_000
                wire.send(hello(c.token))
                if (!saved) {
                    wire.send(JSONObject().put("t", "get").put("xfer", xfer).apply { if ("resume" in can) put("from", got) })
                    while (true) {
                        val m = wire.receive()
                        // Hanging up right after its greeting means the computer no longer offers this file.
                        if (m == null && ++refusals > 2) throw SendProblem("The connection dropped.")
                        if ((m ?: throw IOException()).optString("t") == "file") break
                    }
                    refusals = 0
                    val buffer = ByteArray(512 * 1024)
                    var told = 0L
                    while (got < size) {
                        val n = wire.read(buffer, minOf(buffer.size.toLong(), size - got).toInt())
                        if (n < 0) throw IOException()
                        try { out.write(buffer, 0, n) } catch (_: IOException) { throw SendProblem("The phone could not save it.") }
                        got += n
                        trip.done = got
                        moved.addAndGet(n.toLong())
                        val now = SystemClock.elapsedRealtime()
                        if (now - told > 100) { told = now; item.progress = got.toFloat() / size }
                    }
                    out.close()
                    try { landing.finish() } catch (_: SecurityException) { throw SendProblem("The phone could not save it.") }
                    saved = true
                }
                wire.send(JSONObject().put("t", "got").put("xfer", xfer))
                wire.timeout = 3000
                runCatching { while (wire.receive() != null) { /* it hangs up once it knows */ } }
                Unit
            } }
        }
    }

    /** Keeps the processor going for a transfer when the screen turns off half way. */
    private suspend fun stayingAwake(block: suspend () -> Unit) {
        val lock = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "flash:transfer")
        // Without this the Wi-Fi naps between packets once the screen is off.
        @Suppress("DEPRECATION")
        val mode = if (Build.VERSION.SDK_INT >= 34) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
        val wifi = app.getSystemService(WifiManager::class.java).createWifiLock(mode, "flash:transfer")
        lock.acquire(4 * 60 * 60_000L)
        runCatching { wifi.acquire() }
        try { block() } finally { if (lock.isHeld) lock.release(); runCatching { wifi.release() } }
    }

    // ---------- permissions ----------

    /** Each permission is asked for once, at the moment it helps. */
    fun shouldAsk(permission: String): Boolean =
        app.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED && !prefs.getBoolean("asked $permission", false)

    /** Everything on the welcome screen has been asked, whatever the answers were. */
    fun welcomed(permissions: List<String>) {
        permissions.forEach(::asked)
        prefs.edit().putBoolean("welcomed", true).apply()
        welcome = false
        nudge.trySend(Unit)
    }

    fun asked(permission: String) { prefs.edit().putBoolean("asked $permission", true).apply(); LinkService.refresh(app, this) }
}
