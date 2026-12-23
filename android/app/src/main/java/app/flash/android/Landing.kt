package app.flash.android

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import java.io.IOException

/**
 * A file from the computer being written where the phone keeps its own: photos in
 * Pictures/Flash, videos in Movies/Flash, everything else in Download/Flash.
 * Other apps don't see it until [finish].
 */
class Landing private constructor(private val resolver: ContentResolver, val uri: Uri, val mime: String) {
    fun open(): ParcelFileDescriptor = resolver.openFileDescriptor(uri, "w") ?: throw IOException("Can’t write the file")

    fun finish() { resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null) }
    fun discard() { runCatching { resolver.delete(uri, null, null) } }

    companion object {
        fun mimeOf(name: String) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

        fun create(resolver: ContentResolver, name: String): Landing {
            val mime = mimeOf(name)
            val volume = MediaStore.VOLUME_EXTERNAL_PRIMARY
            val downloads = MediaStore.Downloads.getContentUri(volume) to "Download/Flash"
            val home = when (mime.substringBefore('/')) {
                "image" -> MediaStore.Images.Media.getContentUri(volume) to "Pictures/Flash"
                "video" -> MediaStore.Video.Media.getContentUri(volume) to "Movies/Flash"
                else -> downloads
            }
            // Android refuses some rarer picture types in the gallery. They still fit in Downloads.
            for ((collection, folder) in listOf(home, downloads).distinct()) {
                val row = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                    put(MediaStore.MediaColumns.MIME_TYPE, mime)
                    put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = runCatching { resolver.insert(collection, row) }.getOrNull() ?: continue
                return Landing(resolver, uri, mime)
            }
            throw IOException("Can’t make the file")
        }
    }
}
