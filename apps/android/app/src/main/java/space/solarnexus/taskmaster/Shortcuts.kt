package space.solarnexus.taskmaster

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat

/**
 * The launcher's shortcuts (hold the app's icon): New task and Today, the iPhone's "Add
 * Task" and "Show Today" shortcuts. Completing a task from outside the app is the widgets'
 * check. Set from code, not a shortcuts.xml, so the debug build (another package) has them.
 */
object Shortcuts {
    fun publish(context: Context) {
        val shortcuts =
            listOf(
                shortcut(context, "capture", "New task", R.drawable.ic_shortcut_add, "taskmaster://capture"),
                shortcut(context, "today", "Today", R.drawable.ic_shortcut_today, "taskmaster://today"),
            )
        ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
    }

    private fun shortcut(
        context: Context,
        id: String,
        label: String,
        icon: Int,
        link: String,
    ): ShortcutInfoCompat =
        ShortcutInfoCompat.Builder(context, id)
            .setShortLabel(label)
            .setIcon(IconCompat.createWithResource(context, icon))
            .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse(link), context, MainActivity::class.java))
            .build()
}
