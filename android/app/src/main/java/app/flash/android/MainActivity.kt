package app.flash.android

import android.Manifest
import android.content.ContentResolver
import android.content.Intent
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.widget.MediaController
import android.widget.VideoView
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.IntentCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private val model get() = (application as FlashApp).model

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val clear = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(clear, clear)
        setContent { App() }
        // Coming back to a screen that was once opened by sharing must not send the files again.
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) takeShared(intent)
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); takeShared(intent) }

    /** Files from another app's share menu go straight to the computer. */
    private fun takeShared(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        model.share(sharedFiles(intent))
    }

    override fun onStart() { super.onStart(); model.onForeground() }
    override fun onStop() { super.onStop(); model.onBackground() }

    @Composable
    private fun App() {
        var sheet by remember { mutableStateOf<(@Composable () -> Unit)?>(null) }
        var typing by remember { mutableStateOf(false) }
        var open by remember { mutableStateOf<ShelfItem?>(null) }
        val sending = model.items.any { it.busy }
        AskWhenUseful(quiet = typing || model.welcome || model.pairing != Pairing.Idle)
        SideEffect {
            // A phone that falls asleep half way through a big file would drop the Wi-Fi.
            if (sending) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }

        // Android lets Flash read shared files only as long as this screen exists, so leaving it must not end it.
        BackHandler { moveTaskToBack(true) }
        val back = rememberBackdrop()
        Box(Modifier.fillMaxSize().background(Ink.black)) { Box(Modifier.fillMaxSize().behindGlass(back)) {
            if (model.welcome) WelcomeScreen(model)
            else if (model.computer == null) ConnectScreen(model) { typing = true }
            else ShelfScreen(model, { open(it) { item -> open = item } }, { sheet = it }, { typing = true })
            }
            CompositionLocalProvider(LocalBackdrop provides back) {

            NotePill(Modifier.align(Alignment.BottomCenter)) // under the menus, so it never covers a choice

            sheet?.let { BackHandler { sheet = null }; it() }
            if (typing) { BackHandler { typing = false }; CodeSheet(model) { typing = false } }
            // A film is drawn by the system, so there is nothing for the glass to look through.
            open?.let { BackHandler { open = null }; CompositionLocalProvider(LocalBackdrop provides null) { Viewer(it) { open = null } } }
            // Pairing from the shelf (Enter code) has no screen of its own, so say what is going on.
            if (model.computer != null) when (val p = model.pairing) {
                is Pairing.Waiting -> ChoiceSheet("Now click Allow on ${p.name}", listOf(Choice("Cancel") { model.stopPairing() }), model::stopPairing)
                is Pairing.Reaching -> ChoiceSheet("Connecting…", listOf(Choice("Cancel") { model.stopPairing() }), model::stopPairing)
                is Pairing.Failed -> ChoiceSheet(p.message, listOf(Choice("OK") { model.stopPairing() }), model::stopPairing)
                Pairing.Idle -> {}
            }
            }
            Bloom()
        }
    }

    /** Photos and videos open inside Flash; anything else in the app that handles it. */
    private fun open(item: ShelfItem, inside: (ShelfItem) -> Unit) {
        if (item.isImage || item.isVideo) return inside(item)
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(item.uri, item.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching { startActivity(view) }.onFailure { model.note = Note("No app on this phone opens ${item.badge} files.", bad = true) }
    }

    @Composable
    private fun NotePill(modifier: Modifier) {
        val note = model.note
        var last by remember { mutableStateOf(Note("")) }
        LaunchedEffect(note) {
            if (note != null) { last = note; delay(if (note.bad) 5000 else 3000); model.note = null }
        }
        AnimatedVisibility(note != null, modifier.navigationBarsPadding().padding(24.dp, 0.dp, 24.dp, 78.dp), fadeIn(), fadeOut()) {
            val shown = note ?: last
            Label(
                shown.text, Modifier.glass(22.dp, Ink.thick, blur = 12.dp).padding(20.dp, 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                14.sp, if (shown.bad) Ink.red else Ink.text, align = TextAlign.Center,
            )
        }
    }

    /** Bluetooth only when the Wi-Fi didn't find the computer; the direct link when a file is slow; notifications once there is something to be told. */
    @Composable
    private fun AskWhenUseful(quiet: Boolean) {
        var asking by remember { mutableStateOf("") }
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { model.asked(asking) }
        val stuck = !model.online && model.found.isEmpty()
        LaunchedEffect(stuck, model.online, quiet, model.wantsDirect) {
            val (permission, wait) = when {
                quiet -> return@LaunchedEffect // never in the middle of something
                model.wantsDirect -> DirectLink.PERMISSION to 300L
                stuck && Nearby.possible -> Manifest.permission.BLUETOOTH_SCAN to 8000L
                model.online && Build.VERSION.SDK_INT >= 33 -> Manifest.permission.POST_NOTIFICATIONS to 1500L
                else -> return@LaunchedEffect
            }
            if (!model.shouldAsk(permission)) return@LaunchedEffect
            delay(wait)
            asking = permission
            ask.launch(permission)
        }
    }

    @Composable
    private fun Bloom() {
        val light = remember { Animatable(0f) }
        val haptics = LocalHapticFeedback.current
        // The app outlives its screen, so only react to files that land from now on.
        var landed by remember { mutableIntStateOf(model.arrivals) }
        LaunchedEffect(model.arrivals) {
            if (model.arrivals == landed) return@LaunchedEffect
            landed = model.arrivals
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            light.snapTo(0.35f); light.animateTo(0f, tween(550))
        }
        var bloomed by remember { mutableIntStateOf(model.blooms) }
        LaunchedEffect(model.blooms) { if (model.blooms != bloomed) { bloomed = model.blooms; light.snapTo(0.95f); light.animateTo(0f, tween(750)) } }
        if (light.value > 0) Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = light.value)))
    }
}

/** What another app shared. Only what that app offers through Android, never a path: it could lead to Flash's own files. */
private fun sharedFiles(intent: Intent): List<Uri> {
    val named = runCatching {
        if (intent.action == Intent.ACTION_SEND) listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        else IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
    }.getOrNull().orEmpty()
    val clip = intent.clipData
    val all = named.ifEmpty { (0 until (clip?.itemCount ?: 0)).mapNotNull { clip!!.getItemAt(it).uri } }
    return all.filter { it.scheme == ContentResolver.SCHEME_CONTENT }.distinct()
}

@Composable
private fun Viewer(item: ShelfItem, onClose: () -> Unit) = Box(Modifier.fillMaxSize().background(Color.Black), Alignment.Center) {
    val context = LocalContext.current
    var broken by remember { mutableStateOf(false) }
    if (item.isVideo) {
        AndroidView({ c ->
            VideoView(c).apply {
                setMediaController(MediaController(c).also { it.setAnchorView(this) })
                setOnErrorListener { _, _, _ -> broken = true; true }
                setVideoURI(item.uri)
                setOnPreparedListener { start() }
            }
        }, Modifier.systemBarsPadding(), onRelease = { it.stopPlayback() })
    } else {
        val picture by produceState<ImageBitmap?>(item.picture, item) {
            withContext(Dispatchers.IO) {
                runCatching {
                    ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, item.uri)) { d, info, _ ->
                        d.setTargetSampleSize(maxOf(1, maxOf(info.size.width, info.size.height) / 2400))
                    }.asImageBitmap()
                }.getOrNull()
            }?.let { value = it } ?: run { broken = value == null }
        }
        picture?.let { Image(it, item.name, Modifier.fillMaxSize()) }
    }
    if (broken) Label("This file can’t be shown.", color = Ink.dim)
    RoundButton("Close", onClose, Modifier.align(Alignment.TopStart).statusBarsPadding().padding(14.dp)) { CloseIcon() }
}
