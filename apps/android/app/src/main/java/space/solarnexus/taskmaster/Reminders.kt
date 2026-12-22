package space.solarnexus.taskmaster

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import uniffi.taskmaster_mobile.ReminderKind

/**
 * Keeps Android's alarms equal to what the core says should remind: due dates (at 9:00)
 * and planned time blocks over the coming week, as on the iPhone. Runs after every change
 * and at boot; the keys the core gives make it a diff.
 */
object Reminders {
    private const val CHANNEL = "reminders"
    private const val PREFS = "reminders"
    private const val SCHEDULED = "scheduled"

    /** Minutes after midnight when a due date reminds. */
    private const val DUE_MINUTE = 9u * 60u
    private const val DAYS = 7L
    private const val LIMIT = 60
    private const val DAY_MS = 86_400_000L

    const val EXTRA_TASK = "task_id"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_KIND = "kind"

    fun createChannel(context: Context) {
        val channel = NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH)
        channel.description = "Tasks due today and planned time blocks"
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    fun schedule(context: Context, session: Session) {
        val now = System.currentTimeMillis()
        val wanted =
            runCatching { session.core.reminders(now, now + DAYS * DAY_MS, DUE_MINUTE, Session.day()) }
                .getOrNull()?.take(LIMIT) ?: return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val scheduled = prefs.getStringSet(SCHEDULED, emptySet()).orEmpty()
        val keys = wanted.map { it.key }.toSet()
        val alarms = context.getSystemService(AlarmManager::class.java)
        for (key in scheduled - keys) {
            alarms.cancel(pending(context, key, null))
        }
        for (reminder in wanted) {
            if (reminder.key in scheduled) continue
            val intent =
                Intent(context, ReminderReceiver::class.java)
                    .putExtra(EXTRA_TASK, reminder.taskId)
                    .putExtra(EXTRA_TITLE, reminder.title)
                    .putExtra(EXTRA_KIND, reminder.kind.name)
            val operation = pending(context, reminder.key, intent)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, reminder.at, operation)
            } else {
                // Without the exact-alarm permission, Android may deliver a few minutes late.
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, reminder.at, operation)
            }
        }
        prefs.edit { putStringSet(SCHEDULED, keys) }
    }

    private fun pending(context: Context, key: String, intent: Intent?): PendingIntent =
        PendingIntent.getBroadcast(
            context,
            key.hashCode(),
            (intent ?: Intent(context, ReminderReceiver::class.java)).setAction("reminder:$key"),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    fun show(context: Context, intent: Intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val taskId = intent.getStringExtra(EXTRA_TASK) ?: return
        val open =
            PendingIntent.getActivity(
                context,
                taskId.hashCode(),
                Intent(context, MainActivity::class.java)
                    .setAction("task:$taskId")
                    .putExtra(EXTRA_TASK, taskId)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val due = intent.getStringExtra(EXTRA_KIND) == ReminderKind.DUE.name
        val notification =
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(intent.getStringExtra(EXTRA_TITLE))
                .setContentText(if (due) "Due today" else "Planned now")
                .setContentIntent(open)
                .setAutoCancel(true)
                .build()
        NotificationManagerCompat.from(context).notify(intent.action.hashCode(), notification)
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Reminders.show(context, intent)
}

/** Alarms do not survive a restart or an update of the app: schedule them again. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val session = context.taskMaster.session.getOrNull() ?: return
        val done = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                context.getSharedPreferences("reminders", Context.MODE_PRIVATE).edit { clear() }
                Reminders.schedule(context, session)
                // The widgets' timed redraw was an alarm too.
                quietly { Widgets.update(context, session) }
            } finally {
                done.finish()
            }
        }
    }
}
