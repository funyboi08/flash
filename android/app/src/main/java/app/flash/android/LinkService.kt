package app.flash.android

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.IBinder

class FlashApp : Application() {
    /** Outlives the screen, so files still arrive while another app is open. */
    val model by lazy { FlashModel(this) }
}

/** Keeps Flash reachable for the computer while it is not on screen. */
class LinkService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val model = (application as FlashApp).model
        if (intent?.action == OFF) {
            model.stayReady(false)
        } else runCatching {
            startForeground(ID, status(this, model), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            return START_NOT_STICKY
        }
        stopSelf()
        return START_NOT_STICKY
    }

    companion object {
        private const val ID = 1
        private const val OFF = "off"
        private const val LINK = "link"
        private const val FILES = "files"

        fun start(context: Context) { runCatching { context.startForegroundService(Intent(context, LinkService::class.java)) } }
        fun stop(context: Context) { context.stopService(Intent(context, LinkService::class.java)) }

        private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java).also {
            it.createNotificationChannel(NotificationChannel(LINK, "Ready to receive", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
            it.createNotificationChannel(NotificationChannel(FILES, "Files from your computer", NotificationManager.IMPORTANCE_DEFAULT))
        }

        private fun open(context: Context) = PendingIntent.getActivity(
            context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
        )

        private fun status(context: Context, model: FlashModel): Notification {
            manager(context)
            val name = model.computer?.name ?: "your computer"
            val off = PendingIntent.getService(context, 1, Intent(context, LinkService::class.java).setAction(OFF), PendingIntent.FLAG_IMMUTABLE)
            return Notification.Builder(context, LINK).setSmallIcon(R.drawable.ic_bolt).setOngoing(true).setShowWhen(false)
                .setContentTitle(if (model.online) "Ready for files from $name" else "Looking for $name")
                .setContentIntent(open(context))
                .addAction(Notification.Action.Builder(null as Icon?, "Turn off", off).build())
                .build()
        }

        /** Only changes the notification that is already there. */
        fun refresh(context: Context, model: FlashModel) {
            val m = manager(context)
            if (m.activeNotifications.any { it.id == ID }) m.notify(ID, status(context, model))
        }

        fun arrived(context: Context, item: ShelfItem) {
            manager(context).notify(item.id, 2, Notification.Builder(context, FILES).setSmallIcon(R.drawable.ic_bolt).setAutoCancel(true)
                .setContentTitle(item.name).setContentText("${sizeText(item.size)} from ${item.from}").setContentIntent(open(context)).build())
        }
    }
}
