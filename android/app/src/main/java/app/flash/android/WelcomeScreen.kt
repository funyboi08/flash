package app.flash.android

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The first thing on a new phone: what Flash is about to ask for and why, then the questions, then connecting. */
@Composable
fun WelcomeScreen(model: FlashModel) {
    val needs = Needs.list(Build.VERSION.SDK_INT).filter(model::shouldAsk)
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { model.welcomed(needs) }

    val back = rememberBackdrop()

    var logo by remember { mutableStateOf<Offset?>(null) }

    Box(Modifier.fillMaxSize().behindGlass(back).night().drawBehind {
        logo?.let { drawCircle(glow(Ink.blue.copy(alpha = 0.7f), it, 190.dp.toPx()), 190.dp.toPx(), it); drawCircle(glow(Color(0x99FFA63D), it, 92.dp.toPx()), 92.dp.toPx(), it) }
    })
    CompositionLocalProvider(LocalBackdrop provides back) { Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), Arrangement.Center, Alignment.CenterHorizontally) {
            Spacer(Modifier.height(24.dp))
            Box(Modifier.onGloballyPositioned { logo = it.boundsInRoot().center }.size(104.dp).glass(blur = 2.dp, bend = 44.dp), Alignment.Center) { BoltIcon(50.dp, Ink.gold) }
            Label("Welcome to Flash", Modifier.padding(top = 20.dp), 30.sp, weight = FontWeight.Bold, align = TextAlign.Center)
            Label("Send files between this phone and your Mac over Wi‑Fi. Fast, private and without the internet.", Modifier.padding(12.dp, 6.dp), 16.sp, Ink.dim, align = TextAlign.Center)
            Column(Modifier.padding(top = 22.dp).fillMaxWidth().glass(30.dp).padding(20.dp, 10.dp)) {
                Point("1", "Open Flash on your Mac", "Both need to be on the same Wi‑Fi.")
                var n = 2
                if (needs.any { it != Manifest.permission.POST_NOTIFICATIONS }) {
                    Point("${n++}", "Allow nearby devices", "To find your Mac and link to it directly for big files. Flash never looks up where you are.")
                }
                if (Manifest.permission.POST_NOTIFICATIONS in needs) Point("${n++}", "Allow notifications", "To tell you when a file from your Mac arrives.")
                Point("$n", "Hold the big circle", "Then click Allow on your Mac. You only do this once.")
            }
            Spacer(Modifier.height(24.dp))
        }
        TextButton("Continue", { if (needs.isEmpty()) model.welcomed(needs) else ask.launch(needs.toTypedArray()) }, Modifier.padding(bottom = 14.dp).fillMaxWidth(), strong = true)
    } }
}

@Composable
private fun Point(mark: String, title: String, why: String) = Row(Modifier.fillMaxWidth().padding(vertical = 11.dp)) {
    Label(mark, Modifier.width(26.dp), 16.sp, Ink.gold, FontWeight.Bold)
    Column {
        Label(title, size = 16.sp, weight = FontWeight.SemiBold)
        Label(why, Modifier.padding(top = 2.dp), 14.sp, Ink.dim)
    }
}

/** What Flash can use on a given Android version. Older ones would want the location permission instead, so there it does without. */
object Needs {
    fun list(sdk: Int) = buildList {
        if (sdk >= 31) add(Manifest.permission.BLUETOOTH_SCAN)
        if (sdk >= 33) { add(Manifest.permission.NEARBY_WIFI_DEVICES); add(Manifest.permission.POST_NOTIFICATIONS) }
    }
}
