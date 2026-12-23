package space.solarnexus.taskmaster

import android.appwidget.AppWidgetManager
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import uniffi.taskmaster_mobile.AgendaDay
import uniffi.taskmaster_mobile.AgendaItem
import uniffi.taskmaster_mobile.AgendaKind
import uniffi.taskmaster_mobile.CalendarAvailability
import uniffi.taskmaster_mobile.DaySpan
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Locale

/**
 * The Calendar widget, the same three views as the iPhone's: today from now on, three days,
 * or the month, picked in CalendarWidgetSetup. All that the desktop's calendar draws is
 * there: events, meetings, time blocks, planned tasks and due ones (`Core.agenda`).
 *
 * Built from small RemoteViews put inside one another, as many as the widget's size holds.
 * A launcher can apply an update to the views it already shows, so each container is
 * emptied before it is filled, and what one view hides the others show again.
 */
object CalendarWidgets {
    // Heights in dp, at the standard text size.
    private const val PADDING = 16
    private const val HEADER = 26
    private const val ROW = 26
    private const val DAY_HEAD = 20
    private const val CHIP = 17
    private const val WEEKDAYS = 14
    private const val NUMBER = 17
    private const val TITLE = 14
    private const val DOTS = 5

    // Widths in dp: the widget's sides, and what a column leaves free.
    private const val SIDES = 24
    private const val GAP = 6

    /** The text size of a day's number, before the phone's own text scale. */
    private const val NUMBER_TEXT = 11f

    /** The width under which three days go one under the other. */
    private const val COLUMNS_FROM = 200

    /** The width from which a month without titles has today's list beside it. */
    private const val PANES_FROM = 250

    private class Page(
        val context: Context,
        val now: Long,
        val today: String,
        val days: List<AgendaDay>,
        val spans: List<DaySpan>,
        val note: String?,
        val width: Int,
        /** The height for the rows under the header, at the standard text size. */
        val height: Int,
        val fontScale: Float,
    ) {
        val locale: Locale = context.resources.configuration.locales[0]
        private val clock = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault())

        fun time(ms: Long): String = clock.format(Instant.ofEpochMilli(ms))

        fun items(date: String): List<AgendaItem> = days.firstOrNull { it.date == date }?.items.orEmpty()
    }

    fun draw(
        context: Context,
        session: Session,
        manager: AppWidgetManager,
        widgetIds: IntArray,
    ) {
        val now = System.currentTimeMillis()
        val today = Session.today()
        // The phone's copy of the calendar: a widget never goes to the network for it.
        val note = runCatching { noteFor(session.core.calendarInfo().availability) }.getOrNull()
        val fontScale = context.resources.configuration.fontScale.coerceAtLeast(1f)
        for (id in widgetIds) {
            val span = Widgets.span(context, id)
            val spans = span.days(today)
            val (width, height) = size(manager.getAppWidgetOptions(id))
            val views = RemoteViews(context.packageName, R.layout.widget_calendar)
            views.removeAllViews(R.id.body)
            views.setViewVisibility(R.id.top, View.VISIBLE)
            views.setOnClickPendingIntent(R.id.top, Widgets.open(context, dayLink(today.toString())))
            runCatching { session.core.agenda(spans, now) }
                .onSuccess { days ->
                    val room = ((height - PADDING - HEADER) / fontScale).toInt()
                    val page = Page(context, now, today.toString(), days, spans, note, width, room, fontScale)
                    when (span) {
                        CalendarSpan.DAY -> day(page, views)
                        CalendarSpan.THREE_DAYS -> threeDays(page, views)
                        CalendarSpan.MONTH -> month(page, views)
                    }
                }.onFailure {
                    views.setTextViewText(R.id.header, "Calendar")
                    views.addView(R.id.body, line(context, describe(it)))
                }
            manager.updateAppWidget(id, views)
        }
    }

    private fun noteFor(availability: CalendarAvailability): String? =
        when (availability) {
            CalendarAvailability.ON_DESKTOP -> "Events stay on the desktop"
            CalendarAvailability.NOT_CONNECTED -> "No calendar connected"
            CalendarAvailability.UNSUPPORTED -> "Server too old for events"
            else -> null
        }

    /** The widget's width and height in dp, held upright. */
    private fun size(options: Bundle): Pair<Int, Int> {
        val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
        val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
        return (if (width > 0) width else 250) to (if (height > 0) height else 120)
    }

    private fun header(
        page: Page,
        views: RemoteViews,
        title: String,
    ) {
        views.setTextViewText(R.id.header, title)
        val note = page.note.takeIf { page.width >= COLUMNS_FROM }
        views.setViewVisibility(R.id.note, if (note == null) View.GONE else View.VISIBLE)
        views.setTextViewText(R.id.note, note.orEmpty())
    }

    // The day

    private fun day(
        page: Page,
        views: RemoteViews,
    ) {
        header(page, views, dayTitle(page))
        dayRows(page, views, R.id.body, page.height / ROW)
    }

    private fun dayTitle(page: Page): String =
        LocalDate.parse(page.today).format(DateTimeFormatter.ofPattern("EEE d MMM", page.locale))

    /** What is left of today, a row each. */
    private fun dayRows(
        page: Page,
        views: RemoteViews,
        into: Int,
        room: Int,
    ) {
        val items = Agenda.left(page.items(page.today), page.now)
        if (items.isEmpty()) views.addView(into, line(page.context, "Nothing more planned today."))
        val (shown, more) = Agenda.fit(items.size, room.coerceAtLeast(1))
        for (item in items.take(shown)) {
            val row = RemoteViews(page.context.packageName, R.layout.widget_calendar_row)
            mark(page.context, row, item)
            val on = item.startAt?.let { it <= page.now } == true
            val time =
                when (item.kind) {
                    AgendaKind.DUE -> "Due"
                    AgendaKind.PLANNED -> null
                    else -> item.startAt?.let { if (on) "Now" else page.time(it) } ?: "All day"
                }
            row.setViewVisibility(R.id.time, if (time == null) View.GONE else View.VISIBLE)
            row.setTextViewText(R.id.time, time.orEmpty())
            if (on) Widgets.tint(page.context, row, R.id.time, R.color.widget_accent)
            row.setTextViewText(R.id.text, item.title)
            row.setOnClickPendingIntent(R.id.row, Widgets.open(page.context, link(item, page.today)))
            views.addView(into, row)
        }
        if (more > 0) views.addView(into, line(page.context, "+$more more"))
    }

    // Three days

    private fun threeDays(
        page: Page,
        views: RemoteViews,
    ) {
        if (page.width < COLUMNS_FROM) {
            // One under the other, sharing the height.
            views.setViewVisibility(R.id.top, View.GONE)
            val each = (page.height + HEADER) / page.spans.size
            for (span in page.spans) dayColumn(page, views, R.id.body, span, (each - DAY_HEAD) / CHIP)
            return
        }
        // The days' own headings are the header; a note takes its line when there is one.
        header(page, views, "")
        val room = if (page.note == null) page.height + HEADER else page.height
        if (page.note == null) views.setViewVisibility(R.id.top, View.GONE)
        val columns = RemoteViews(page.context.packageName, R.layout.widget_calendar_columns)
        columns.removeAllViews(R.id.columns)
        for (span in page.spans) {
            val column = RemoteViews(page.context.packageName, R.layout.widget_calendar_column)
            column.removeAllViews(R.id.column)
            dayColumn(page, column, R.id.column, span, (room - DAY_HEAD) / CHIP)
            columns.addView(R.id.columns, column)
        }
        views.addView(R.id.body, columns)
    }

    private fun dayColumn(
        page: Page,
        views: RemoteViews,
        into: Int,
        span: DaySpan,
        room: Int,
    ) {
        val isToday = span.date == page.today
        val head = RemoteViews(page.context.packageName, R.layout.widget_calendar_day)
        head.setTextViewText(R.id.text, LocalDate.parse(span.date).format(DateTimeFormatter.ofPattern("EEE d", page.locale)))
        if (isToday) Widgets.tint(page.context, head, R.id.text, R.color.widget_accent)
        head.setOnClickPendingIntent(R.id.text, Widgets.open(page.context, dayLink(span.date)))
        views.addView(into, head)
        val items = Agenda.left(page.items(span.date), page.now)
        if (items.isEmpty()) views.addView(into, line(page.context, if (isToday) "Nothing more" else "Nothing"))
        val (shown, more) = Agenda.fit(items.size, room.coerceAtLeast(1))
        for (item in items.take(shown)) {
            val chip = RemoteViews(page.context.packageName, R.layout.widget_calendar_chip)
            mark(page.context, chip, item)
            val start = item.startAt
            val time =
                when {
                    start == null -> null
                    start <= page.now -> "Now"
                    item.continues -> Agenda.until(item, span.endAt)?.let { "to ${page.time(it)}" }
                    else -> page.time(start)
                }
            chip.setTextViewText(R.id.text, listOfNotNull(time, item.title).joinToString(" "))
            chip.setOnClickPendingIntent(R.id.row, Widgets.open(page.context, link(item, span.date)))
            views.addView(into, chip)
        }
        if (more > 0) views.addView(into, line(page.context, "+$more more"))
    }

    // The month

    /**
     * Whole weeks: titles where the cells have room for them, else a dot for each thing,
     * with what is left of today beside the month when the widget is wide.
     */
    private fun month(
        page: Page,
        views: RemoteViews,
    ) {
        val month = LocalDate.parse(page.today)
        val weeks = page.spans.chunked(7)
        // One title a day would mostly read "+2": dots say more until two fit.
        val titles =
            (((page.height - WEEKDAYS) / weeks.size - NUMBER) / TITLE)
                .takeIf { it >= 2 && page.width >= PANES_FROM } ?: 0
        header(page, views, month.format(DateTimeFormatter.ofPattern("LLLL yyyy", page.locale)).replaceFirstChar { it.titlecase(page.locale) })
        if (titles > 0 || page.width < PANES_FROM) {
            weeks(page, views, R.id.body, weeks, titles, page.width - SIDES)
            return
        }
        val panes = RemoteViews(page.context.packageName, R.layout.widget_calendar_columns)
        panes.removeAllViews(R.id.columns)
        val left = RemoteViews(page.context.packageName, R.layout.widget_calendar_column)
        left.removeAllViews(R.id.column)
        weeks(page, left, R.id.column, weeks, 0, (page.width - SIDES) / 2 - GAP)
        val right = RemoteViews(page.context.packageName, R.layout.widget_calendar_column)
        right.removeAllViews(R.id.column)
        dayRows(page, right, R.id.column, page.height / ROW)
        panes.addView(R.id.columns, left)
        panes.addView(R.id.columns, right)
        views.addView(R.id.body, panes)
    }

    private fun weeks(
        page: Page,
        views: RemoteViews,
        into: Int,
        weeks: List<List<DaySpan>>,
        titles: Int,
        width: Int,
    ) {
        val initials = RemoteViews(page.context.packageName, R.layout.widget_calendar_weekdays)
        initials.removeAllViews(R.id.week)
        for (span in weeks.first()) {
            val day = RemoteViews(page.context.packageName, R.layout.widget_calendar_weekday)
            day.setTextViewText(R.id.text, LocalDate.parse(span.date).dayOfWeek.getDisplayName(TextStyle.NARROW_STANDALONE, page.locale))
            initials.addView(R.id.week, day)
        }
        views.addView(into, initials)
        // With large text a number still fits its cell: two digits are about 1.2 times as
        // wide as the text is high.
        val tall = (page.height - WEEKDAYS) * page.fontScale / weeks.size - DOTS
        val number = minOf(NUMBER_TEXT * page.fontScale, (width / 7f - 2) / 1.2f, tall / 1.3f)
        for (week in weeks) {
            val row = RemoteViews(page.context.packageName, R.layout.widget_calendar_week)
            row.removeAllViews(R.id.week)
            for (span in week) row.addView(R.id.week, cell(page, span, titles, number))
            views.addView(into, row)
        }
    }

    private fun cell(
        page: Page,
        span: DaySpan,
        titles: Int,
        number: Float,
    ): RemoteViews {
        val context = page.context
        val date = LocalDate.parse(span.date)
        val items = Agenda.inMonth(page.items(span.date))
        val cell = RemoteViews(context.packageName, R.layout.widget_calendar_cell)
        cell.setTextViewText(R.id.number, date.dayOfMonth.toString())
        cell.setTextViewTextSize(R.id.number, TypedValue.COMPLEX_UNIT_DIP, number)
        when {
            span.date == page.today -> {
                cell.setInt(R.id.number, "setBackgroundResource", R.drawable.widget_today)
                Widgets.tint(context, cell, R.id.number, R.color.widget_on_accent)
            }
            span.date.take(7) != page.today.take(7) -> Widgets.tint(context, cell, R.id.number, R.color.widget_muted)
        }
        val name = date.format(DateTimeFormatter.ofPattern("EEEE d MMMM", page.locale))
        cell.setContentDescription(R.id.cell, "$name, ${if (items.size == 1) "1 item" else "${items.size} items"}")
        cell.setOnClickPendingIntent(R.id.cell, Widgets.open(context, dayLink(span.date)))
        if (titles > 0) {
            val (shown, more) = Agenda.fit(items.size, titles)
            for (item in items.take(shown)) {
                val title = RemoteViews(context.packageName, R.layout.widget_calendar_title)
                title.setTextViewText(R.id.text, item.title)
                val c = color(context, item)
                val alpha = if (item.closed) 0x20 else 0x48
                title.setInt(R.id.text, "setBackgroundColor", Color.argb(alpha, Color.red(c), Color.green(c), Color.blue(c)))
                if (item.closed) Widgets.tint(context, title, R.id.text, R.color.widget_muted)
                cell.addView(R.id.cell, title)
            }
            if (more > 0) {
                val rest = RemoteViews(context.packageName, R.layout.widget_calendar_title)
                rest.setTextViewText(R.id.text, "+$more")
                Widgets.tint(context, rest, R.id.text, R.color.widget_muted)
                cell.addView(R.id.cell, rest)
            }
        } else if (items.isNotEmpty()) {
            val dots = RemoteViews(context.packageName, R.layout.widget_calendar_dots)
            dots.removeAllViews(R.id.dots)
            for (item in items.take(3)) {
                val dot = RemoteViews(context.packageName, R.layout.widget_calendar_dot)
                paint(context, dot, item)
                dots.addView(R.id.dots, dot)
            }
            cell.addView(R.id.cell, dots)
        }
        return cell
    }

    // Shared

    private fun line(
        context: Context,
        text: String,
    ) = RemoteViews(context.packageName, R.layout.widget_calendar_line).apply { setTextViewText(R.id.text, text) }

    /** A bar for what takes time, a circle for a planned task, a flag for a due one. */
    private fun mark(
        context: Context,
        views: RemoteViews,
        item: AgendaItem,
    ) {
        val shape =
            when (item.kind) {
                AgendaKind.PLANNED -> R.drawable.widget_ring
                AgendaKind.DUE -> R.drawable.widget_flag
                else -> R.drawable.widget_bar
            }
        views.setImageViewResource(R.id.mark, shape)
        // Bars and circles carry their colour's meaning; a flag is always the due colour.
        paint(context, views, item, own = item.kind != AgendaKind.DUE)
    }

    private fun paint(
        context: Context,
        views: RemoteViews,
        item: AgendaItem,
        own: Boolean = true,
    ) {
        val fixed = item.color?.takeIf { own }?.let(::parse)
        val fallback = if (item.kind == AgendaKind.DUE) R.color.widget_due else R.color.widget_accent
        when {
            fixed != null -> views.setInt(R.id.mark, "setColorFilter", fixed)
            // From Android 12 the resource, so it follows the light or dark theme.
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> views.setColor(R.id.mark, "setColorFilter", fallback)
            else -> views.setInt(R.id.mark, "setColorFilter", context.getColor(fallback))
        }
    }

    private fun parse(hex: String): Int? = runCatching { Color.parseColor(hex) }.getOrNull()

    /** The colour of its calendar or project. */
    private fun color(
        context: Context,
        item: AgendaItem,
    ): Int =
        item.color?.let(::parse)
            ?: context.getColor(if (item.kind == AgendaKind.DUE) R.color.widget_due else R.color.widget_accent)

    private fun dayLink(date: String): Uri = Uri.parse("taskmaster://day?date=$date")

    /** Its task, else its day (the phone has no page for an event or a meeting). */
    private fun link(
        item: AgendaItem,
        date: String,
    ): Uri = item.taskId?.let { Uri.parse("taskmaster://task/$it") } ?: dayLink(date)
}
