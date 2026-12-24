package app.flash.android

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Job
import org.json.JSONArray
import org.json.JSONObject

/** One file on the phone's shelf: waiting to go, or sent [from] a computer. */
class ShelfItem(val uri: Uri, val name: String, val size: Long, val mime: String, val addedAt: Long, val from: String? = null) {
    val id: String = UUID.randomUUID().toString()
    val isVideo get() = mime.startsWith("video/")
    val isImage get() = mime.startsWith("image/")
    val badge: String get() = name.substringAfterLast('.', "").ifEmpty { "file" }.take(4).uppercase()

    var picture by mutableStateOf<ImageBitmap?>(null)
    var sending by mutableStateOf(false)
    /** On its way here from the computer. */
    var arriving by mutableStateOf(false)
    val busy get() = sending || arriving
    var progress by mutableFloatStateOf(0f)
    /** What this trip is called between the phone and the computer. */
    var xfer: String? = null

    /** Its picture being made. */
    var loading: Job? = null
    /** A small copy of the picture, for the card on the computer's screen. */
    @Volatile var thumb: String? = null

    /** The computer's own small picture, until the file is here. */
    fun borrowPicture(base64: String) {
        val bytes = runCatching { Base64.decode(base64, Base64.DEFAULT) }.getOrNull() ?: return
        picture = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
    }

    fun loadPicture(resolver: ContentResolver) {
        val full = runCatching { resolver.loadThumbnail(uri, Size(720, 720), null) }.getOrNull() ?: return
        val side = minOf(full.width, full.height)
        val square = Bitmap.createBitmap(full, (full.width - side) / 2, (full.height - side) / 2, side, side)
        val soft = if (square.config == Bitmap.Config.HARDWARE) square.copy(Bitmap.Config.ARGB_8888, false) else square
        val small = Bitmap.createScaledBitmap(soft, minOf(side, 420), minOf(side, 420), true)
        val jpeg = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 78, it) }
        thumb = Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
        picture = soft.asImageBitmap()
    }

    /** The file's bytes and exactly how many there are. */
    fun open(context: Context): Pair<FileInputStream, Long> {
        val fd = context.contentResolver.openFileDescriptor(uri, "r") ?: throw IOException("Can’t open $name")
        if (fd.statSize >= 0) return android.os.ParcelFileDescriptor.AutoCloseInputStream(fd) to fd.statSize
        fd.close()
        // Some apps only offer a stream. Its length is needed up front, so keep a copy first.
        val copy = File.createTempFile("send", null, context.cacheDir)
        context.contentResolver.openInputStream(uri)?.use { from -> copy.outputStream().use { from.copyTo(it) } }
            ?: throw IOException("Can’t open $name")
        val stream = copy.inputStream()
        val length = copy.length()
        copy.delete() // the open stream keeps the data alive until it is closed
        return stream to length
    }

    fun toJson(): JSONObject = JSONObject().put("uri", uri.toString()).put("name", name).put("size", size)
        .put("mime", mime).put("at", addedAt).put("from", from)

    companion object {
        fun from(resolver: ContentResolver, uri: Uri): ShelfItem? = runCatching {
            runCatching { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
            var name = uri.lastPathSegment?.substringAfterLast('/') ?: "File"
            var size = -1L
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
                if (it.moveToFirst()) {
                    if (!it.isNull(0)) name = it.getString(0)
                    if (!it.isNull(1)) size = it.getLong(1)
                }
            }
            if (size <= 0) size = resolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: 0
            ShelfItem(uri, name, maxOf(0, size), resolver.getType(uri) ?: "application/octet-stream", System.currentTimeMillis())
        }.getOrNull()

        fun listToJson(items: List<ShelfItem>) = JSONArray(items.filter { !it.arriving }.map { it.toJson() }).toString()

        /** The shelf from last time, without files that have since been deleted. */
        fun listFrom(resolver: ContentResolver, json: String?): List<ShelfItem> {
            val saved = runCatching { JSONArray(json ?: "[]") }.getOrDefault(JSONArray())
            return (0 until saved.length()).mapNotNull { i ->
                val o = saved.getJSONObject(i)
                val uri = Uri.parse(o.getString("uri"))
                runCatching { resolver.openFileDescriptor(uri, "r")!!.close() }.getOrNull() ?: return@mapNotNull null
                ShelfItem(uri, o.getString("name"), o.getLong("size"), o.getString("mime"), o.getLong("at"), o.optString("from").ifEmpty { null })
            }
        }
    }
}
