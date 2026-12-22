package space.solarnexus.taskmaster

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.edit
import uniffi.taskmaster_mobile.ListRow
import uniffi.taskmaster_mobile.Scope
import uniffi.taskmaster_mobile.Stage
import uniffi.taskmaster_mobile.TaskRow
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/**
 * The home-screen widgets, the same three as the iPhone's (docs/phone-features.md):
 * - Today: today's open tasks, each with a check that completes it there;
 * - Tasks: the same for a list the person picks (Inbox, a project, a tag, a saved view);
 * - Calendar: what is on now and next today, blocks and events.
 *
 * Drawn with RemoteViews and a fixed number of rows (no collection view), so each row
 * carries its own two actions: complete (a broadcast; the app stays closed) and open.
 * They are redrawn after every change to the data, after a sync in the background, when
 * a block or an event starts or ends, and after midnight.
 */
object Widgets {
    /** Rows a layout holds; how many show depends on the widget's height. */
    private const val ROWS = 8
    private const val ROW_DP = 34
    private const val HEADER_DP = 44

    const val ACTION_COMPLETE = "space.solarnexus.taskmaster.widget.COMPLETE"
    const val ACTION_REFRESH = "space.solarnexus.taskmaster.widget.REFRESH"

    private const val PREFS = "widgets"

    private val rows = intArrayOf(R.id.row0, R.id.row1, R.id.row2, R.id.row3, R.id.row4, R.id.row5, R.id.row6, R.id.row7)
    private val checks = intArrayOf(R.id.check0, R.id.check1, R.id.check2, R.id.check3, R.id.check4, R.id.check5, R.id.check6, R.id.check7)
    private val texts = intArrayOf(R.id.text0, R.id.text1, R.id.text2, R.id.text3, R.id.text4, R.id.text5, R.id.text6, R.id.text7)
    private val times = intArrayOf(R.id.time0, R.id.time1, R.id.time2, R.id.time3, R.id.time4, R.id.time5, R.id.time6, R.id.time7)

    // What the Tasks widget shows, per widget: the list's key (the iPhone's ListEntity id) and name.

    fun list(
        context: Context,
        widgetId: Int,
    ): Pair<String, String>? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val key = prefs.getString("list.$widgetId", null) ?: return null
        return key to (prefs.getString("name.$widgetId", null) ?: "Tasks")
    }

    fun setList(
        context: Context,
        widgetId: Int,
        key: String,
        name: String,
    ) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit {
        putString("list.$widgetId", key)
        putString("name.$widgetId", name)
    }

    fun forget(
        context: Context,
        widgetIds: IntArray,
    ) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit {
        for (id in widgetIds) {
            remove("list.$id")
            remove("name.$id")
        }
    }

    /** Redraws every widget on the home screen. Call off the main thread. */
    fun update(
        context: Context,
        session: Session,
    ) {
        val manager = AppWidgetManager.getInstance(context)
        val today = manager.getAppWidgetIds(ComponentName(context, TodayWidget::class.java))
        val lists = manager.getAppWidgetIds(ComponentName(context, ListWidget::class.java))
        val calendars = manager.getAppWidgetIds(ComponentName(context, CalendarWidget::class.java))
        drawTasks(context, session, manager, today, null)
        drawTasks(context, session, manager, lists, ListWidget::class.java)
        drawCalendar(context, session, manager, calendars)
        scheduleRefresh(context, session, today.isNotEmpty() || lists.isNotEmpty(), calendars.isNotEmpty())
    }

    /** Today's or a list's open tasks; [kind] is null for Today. */
    fun drawTasks(
        context: Context,
        session: Session,
        manager: AppWidgetManager,
        widgetIds: IntArray,
        kind: Class<*>?,
    ) {
        for (id in widgetIds) {
            val views = RemoteViews(context.packageName, R.layout.widget_tasks)
            val picked = if (kind == null) "today" to "Today" else list(context, id)
            val scope = picked?.let { scopeOf(it.first) }
            val title = picked?.second ?: "Tasks"
            val head = picked?.let { Uri.parse(linkFor(it.first, it.second)) } ?: Uri.parse("taskmaster://today")
            views.setOnClickPendingIntent(R.id.header, open(context, head))
            if (scope == null) {
                views.setTextViewText(R.id.header, title)
                show(views, R.id.empty, "Pick a list: hold the widget, then its settings.")
                hideRows(views, 0)
                manager.updateAppWidget(id, views)
                continue
            }
            val result =
                runCatching {
                    session.core.list(scope, Session.day()).mapNotNull { row ->
                        (row as? ListRow.Task)?.task?.takeIf { it.depth == 0u && !it.stage.isClosed() }
                    }
                }
            val tasks = result.getOrNull().orEmpty()
            views.setTextViewText(R.id.header, if (tasks.isEmpty()) title else "$title · ${tasks.size}")
            when {
                result.isFailure -> show(views, R.id.empty, describe(result.exceptionOrNull()!!))
                tasks.isEmpty() -> show(views, R.id.empty, if (kind == null) "Nothing left for today." else "Nothing open here.")
                else -> views.setViewVisibility(R.id.empty, View.GONE)
            }
            val shown = tasks.take(rowsFor(manager.getAppWidgetOptions(id)))
            shown.forEachIndexed { i, task -> taskRow(context, views, i, task) }
            hideRows(views, shown.size)
            manager.updateAppWidget(id, views)
        }
    }

    private fun taskRow(
        context: Context,
        views: RemoteViews,
        i: Int,
        task: TaskRow,
    ) {
        views.setViewVisibility(rows[i], View.VISIBLE)
        views.setViewVisibility(checks[i], View.VISIBLE)
        views.setViewVisibility(times[i], View.GONE)
        views.setTextViewText(texts[i], task.title)
        if (task.overdue) tint(context, views, texts[i], R.color.widget_danger)
        views.setContentDescription(checks[i], "Complete ${task.title}")
        val complete =
            Intent(context, WidgetReceiver::class.java)
                .setAction(ACTION_COMPLETE)
                .setData(Uri.parse("taskmaster://task/${task.id}"))
        views.setOnClickPendingIntent(
            checks[i],
            PendingIntent.getBroadcast(context, 0, complete, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE),
        )
        views.setOnClickPendingIntent(texts[i], open(context, Uri.parse("taskmaster://task/${task.id}")))
    }

    /** Today's plan from now on: blocks and timed events, all-day events first. */
    private fun drawCalendar(
        context: Context,
        session: Session,
        manager: AppWidgetManager,
        widgetIds: IntArray,
    ) {
        if (widgetIds.isEmpty()) return
        val day = Session.day()
        val now = System.currentTimeMillis()
        // The phone's copy of the calendar: a widget never goes to the network for it.
        val blocks = runCatching { session.core.dayBlocks(day.today, day) }.getOrDefault(emptyList())
        val events = runCatching { session.core.dayEvents(day.today, day) }.getOrDefault(emptyList())
        val allDay = events.filter { it.startAt == null }
        val ahead = Agenda.ahead(Agenda.slots(blocks, events), now)
        val clock = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault())
        val date = DateTimeFormatter.ofPattern("EEE d MMM").withZone(ZoneId.systemDefault())
        for (id in widgetIds) {
            val views = RemoteViews(context.packageName, R.layout.widget_tasks)
            views.setTextViewText(R.id.header, date.format(Instant.ofEpochMilli(now)))
            views.setOnClickPendingIntent(R.id.header, open(context, Uri.parse("taskmaster://day")))
            if (allDay.isEmpty() && ahead.isEmpty()) {
                show(views, R.id.empty, "Nothing more planned today.")
            } else {
                views.setViewVisibility(R.id.empty, View.GONE)
            }
            val limit = rowsFor(manager.getAppWidgetOptions(id))
            var i = 0
            for (event in allDay) {
                if (i == limit) break
                slotRow(context, views, i++, "All day", event.title, null, false)
            }
            for (slot in ahead) {
                if (i == limit) break
                val on = slot.start <= now
                val time = if (on) "Now" else clock.format(Instant.ofEpochMilli(slot.start))
                slotRow(context, views, i++, time, slot.title, slot.taskId, on)
            }
            hideRows(views, i)
            manager.updateAppWidget(id, views)
        }
    }

    private fun slotRow(
        context: Context,
        views: RemoteViews,
        i: Int,
        time: String,
        title: String,
        taskId: String?,
        now: Boolean,
    ) {
        views.setViewVisibility(rows[i], View.VISIBLE)
        views.setViewVisibility(checks[i], View.GONE)
        views.setViewVisibility(times[i], View.VISIBLE)
        views.setTextViewText(times[i], time)
        if (now) tint(context, views, times[i], R.color.widget_accent)
        views.setTextViewText(texts[i], title)
        val link = taskId?.let { "taskmaster://task/$it" } ?: "taskmaster://day"
        views.setOnClickPendingIntent(texts[i], open(context, Uri.parse(link)))
    }

    /**
     * A text colour other than the layout's. From Android 12 it is the resource, so it
     * follows the light or dark theme when the launcher redraws; before, the colour of the
     * moment. Rows left alone keep the layout's own colours, which always follow it.
     */
    private fun tint(
        context: Context,
        views: RemoteViews,
        id: Int,
        color: Int,
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColorStateList(id, "setTextColor", color)
        } else {
            views.setTextColor(id, context.getColor(color))
        }
    }

    private fun show(
        views: RemoteViews,
        id: Int,
        text: String,
    ) {
        views.setViewVisibility(id, View.VISIBLE)
        views.setTextViewText(id, text)
    }

    private fun hideRows(
        views: RemoteViews,
        from: Int,
    ) {
        for (i in from until ROWS) views.setViewVisibility(rows[i], View.GONE)
    }

    /** As many rows as fit the widget's height (at least 1, at most [ROWS]). */
    private fun rowsFor(options: Bundle): Int {
        val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
        if (height <= 0) return 4
        return ((height - HEADER_DP) / ROW_DP).coerceIn(1, ROWS)
    }

    /** Opens the app on a `taskmaster://` link. Its data URI keeps each row's intent apart. */
    private fun open(
        context: Context,
        uri: Uri,
    ): PendingIntent =
        PendingIntent.getActivity(
            context,
            0,
            Intent(Intent.ACTION_VIEW, uri, context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    /**
     * The next redraw nobody asks for: after midnight (a new day changes what Today holds),
     * or sooner when a block or an event on the Calendar widget starts or ends. Not a
     * wake-up alarm: a phone asleep redraws when it wakes.
     */
    private fun scheduleRefresh(
        context: Context,
        session: Session,
        tasks: Boolean,
        calendar: Boolean,
    ) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        val operation =
            PendingIntent.getBroadcast(
                context,
                0,
                Intent(context, WidgetReceiver::class.java).setAction(ACTION_REFRESH),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        if (!tasks && !calendar) {
            alarms.cancel(operation)
            return
        }
        val now = System.currentTimeMillis()
        val zone = ZoneId.systemDefault()
        val midnight =
            Session.today().plusDays(1).atStartOfDay(zone).plusMinutes(1).toInstant().toEpochMilli()
        var at = midnight
        if (calendar) {
            val day = Session.day()
            val blocks = runCatching { session.core.dayBlocks(day.today, day) }.getOrDefault(emptyList())
            val events = runCatching { session.core.dayEvents(day.today, day) }.getOrDefault(emptyList())
            Agenda.nextChange(Agenda.slots(blocks, events), now)?.let { at = minOf(at, it) }
        }
        // On time when the phone lets the app set exact alarms (as the reminders), else
        // within a few minutes.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()) {
            alarms.setExact(AlarmManager.RTC, at, operation)
        } else {
            alarms.set(AlarmManager.RTC, at, operation)
        }
    }

    /** The scope a list key names: `inbox`, `today`, `all`, `project:<id>`, `epic:<id>`, `tag:<id>`, `view:<id>`. */
    fun scopeOf(key: String): Scope? {
        val kind = key.substringBefore(':')
        val id = key.substringAfter(':', "")
        return when (kind) {
            "inbox" -> Scope.Inbox
            "today" -> Scope.Today
            "all" -> Scope.All
            "project" -> id.takeIf { it.isNotEmpty() }?.let { Scope.Project(it) }
            "epic" -> id.takeIf { it.isNotEmpty() }?.let { Scope.Epic(it) }
            "tag" -> id.takeIf { it.isNotEmpty() }?.let { Scope.Tag(it) }
            "view" -> id.takeIf { it.isNotEmpty() }?.let { Scope.View(it) }
            else -> null
        }
    }

    /** Where a tap on a list widget's header goes: the list itself. */
    private fun linkFor(
        key: String,
        name: String,
    ): String =
        when (key) {
            "inbox" -> "taskmaster://inbox"
            "today" -> "taskmaster://today"
            else -> "taskmaster://list/${Uri.encode(key)}?title=${Uri.encode(name)}"
        }

    private fun Stage.isClosed() = this == Stage.DONE || this == Stage.CANCELLED
}

/** Today's open tasks. */
class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(
        context: Context,
        manager: AppWidgetManager,
        widgetIds: IntArray,
    ) = work(context) { Widgets.update(context, it) }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        manager: AppWidgetManager,
        widgetId: Int,
        options: Bundle,
    ) = work(context) { Widgets.update(context, it) }
}

/** The open tasks of a list picked when the widget is placed (ListWidgetSetup). */
class ListWidget : AppWidgetProvider() {
    override fun onUpdate(
        context: Context,
        manager: AppWidgetManager,
        widgetIds: IntArray,
    ) = work(context) { Widgets.update(context, it) }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        manager: AppWidgetManager,
        widgetId: Int,
        options: Bundle,
    ) = work(context) { Widgets.update(context, it) }

    override fun onDeleted(
        context: Context,
        widgetIds: IntArray,
    ) = Widgets.forget(context, widgetIds)
}

/** Today's plan: what is on now, then next. */
class CalendarWidget : AppWidgetProvider() {
    override fun onUpdate(
        context: Context,
        manager: AppWidgetManager,
        widgetIds: IntArray,
    ) = work(context) { Widgets.update(context, it) }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        manager: AppWidgetManager,
        widgetId: Int,
        options: Bundle,
    ) = work(context) { Widgets.update(context, it) }
}

/** A widget's check (complete the task without opening the app) and the timed redraw. */
class WidgetReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        when (intent.action) {
            Widgets.ACTION_COMPLETE -> {
                val taskId = intent.data?.lastPathSegment ?: return
                work(context) { session ->
                    quietly { session.core.setDone(taskId, true) }
                    Widgets.update(context, session)
                }
            }
            Widgets.ACTION_REFRESH -> work(context) { Widgets.update(context, it) }
        }
    }
}
