package live.laplace.eidolon.callaudio

import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps a call going while the app is behind another or the screen is off: without a foreground
 * service of the microphone type, Android mutes a background app's microphone and may freeze it.
 */
class CallService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Comes after the start it ends, whose startForeground has run: a later start keeps it going.
    if (intent?.action == STOP) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    NotificationManagerCompat.from(this).createNotificationChannel(
      NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
        .setName(intent?.getStringExtra(CHANNEL_NAME) ?: "Calls")
        .build()
    )
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(
        this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
    }
    // The icon expo-notifications sets up for the app's notifications, where the build has one.
    val icon = resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: applicationInfo.icon
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setContentTitle(intent?.getStringExtra(TITLE))
      .setContentText(intent?.getStringExtra(TEXT))
      .setSmallIcon(icon)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setOngoing(true)
      .setContentIntent(open)
      .build()
    val type =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      } else {
        0
      }
    ServiceCompat.startForeground(this, ID, notification, type)
    return START_NOT_STICKY
  }

  // Swiped out of the recent apps: the call's own code went with the screen.
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
  }

  companion object {
    private const val ID = 0x0ca11
    private const val CHANNEL = "calls"
    private const val TITLE = "title"
    private const val TEXT = "text"
    private const val CHANNEL_NAME = "channel"
    private const val STOP = "live.laplace.eidolon.callaudio.STOP"

    fun start(context: Context, title: String, text: String, channel: String) {
      val intent = Intent(context, CallService::class.java)
        .putExtra(TITLE, title)
        .putExtra(TEXT, text)
        .putExtra(CHANNEL_NAME, channel)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    fun stop(context: Context) {
      val intent = Intent(context, CallService::class.java).setAction(STOP)
      try {
        // Through the service, behind its start: a stopService that lands before the start's
        // startForeground crashes the app, as a call that fails at once would.
        context.startService(intent)
      } catch (error: IllegalStateException) {
        // Behind another app with the service no longer in the foreground: no start waits on it.
        context.stopService(intent)
      }
    }
  }
}
