package space.solarnexus.taskmaster

import uniffi.taskmaster_mobile.AgendaItem
import uniffi.taskmaster_mobile.BlockItem
import uniffi.taskmaster_mobile.DaySpan
import uniffi.taskmaster_mobile.EventItem
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

/**
 * What the Calendar widget can show. The keys are saved per widget, the same as the
 * iPhone's `CalendarSpan`: add, never rename.
 */
enum class CalendarSpan(
    val key: String,
    val title: String,
    val about: String,
) {
    DAY("day", "Day", "Today, from now on"),
    THREE_DAYS("three_days", "3 days", "Today and the next two"),
    MONTH("month", "Month", "This month; the titles show when the widget is tall enough"),
    ;

    /** The days it shows: a month in whole weeks, Monday first as everywhere in the app. */
    fun days(
        today: LocalDate,
        zone: ZoneId = ZoneId.systemDefault(),
    ): List<DaySpan> {
        val (first, last) =
            when (this) {
                DAY -> today to today
                THREE_DAYS -> today to today.plusDays(2)
                MONTH ->
                    today.withDayOfMonth(1).with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)) to
                        today.with(TemporalAdjusters.lastDayOfMonth()).with(TemporalAdjusters.nextOrSame(DayOfWeek.SUNDAY))
            }
        // Each day's own start: a day is 23 or 25 hours where the clocks change.
        fun start(d: LocalDate) = d.atStartOfDay(zone).toInstant().toEpochMilli()
        return generateSequence(first) { it.plusDays(1) }
            .takeWhile { it <= last }
            .map { DaySpan(it.toString(), start(it), start(it.plusDays(1))) }
            .toList()
    }

    companion object {
        fun parse(key: String?): CalendarSpan? = entries.firstOrNull { it.key == key }
    }
}

/**
 * One thing on the day's plan: a time block (with its task) or a timed calendar event.
 * The Today card shows these.
 */
data class Slot(
    val title: String,
    val start: Long,
    val end: Long,
    val taskId: String? = null,
)

object Agenda {
    // What the Calendar widget keeps of a day: the same rules as the iPhone's `Agenda`.

    /** What is still ahead at [now]: not over, and not done, missed or cancelled. */
    fun left(
        items: List<AgendaItem>,
        now: Long,
    ): List<AgendaItem> = items.filter { !it.closed && (it.endAt ?: Long.MAX_VALUE) > now }

    /**
     * What a month shows on a day: all of it, except what began on an earlier day and has a
     * time (it is on that day).
     */
    fun inMonth(items: List<AgendaItem>): List<AgendaItem> = items.filterNot { it.continues && it.startAt != null }

    /**
     * For something with a time that began on an earlier day: when it ends, if that is on
     * this day ([dayEnd] is the next midnight). Its start would read as this day's.
     */
    fun until(
        item: AgendaItem,
        dayEnd: Long,
    ): Long? = item.endAt?.takeIf { item.continues && item.startAt != null && it < dayEnd }

    /** The next start or end after [now]: when what is on now changes. */
    fun nextStartOrEnd(
        items: List<AgendaItem>,
        now: Long,
    ): Long? = items.flatMap { listOfNotNull(it.startAt, it.endAt) }.filter { it > now }.minOrNull()

    /** How many of [count] things to draw in [room] rows, and how many the last row then counts as "+N". */
    fun fit(
        count: Int,
        room: Int,
    ): Pair<Int, Int> {
        if (count <= room) return count to 0
        val shown = maxOf(room - 1, 0)
        return shown to count - shown
    }

    // The Today card.

    /** The day's blocks and timed events, by start. All-day events are not slots. */
    fun slots(
        blocks: List<BlockItem>,
        events: List<EventItem>,
    ): List<Slot> =
        (
            blocks.map { Slot(it.title, it.startAt, it.endAt, it.taskId) } +
                events.mapNotNull { e ->
                    val start = e.startAt
                    val end = e.endAt
                    if (start != null && end != null) Slot(e.title, start, end) else null
                }
        ).sortedBy { it.start }

    /** What has not ended yet at [now], by start. */
    fun ahead(
        slots: List<Slot>,
        now: Long,
    ): List<Slot> = slots.filter { it.end > now }.sortedBy { it.start }

    /**
     * What is on now or comes next, and what follows it once it ends (an overlap is not
     * "then"). Null when nothing is left today.
     */
    fun nowNext(
        slots: List<Slot>,
        now: Long,
    ): Pair<Slot, Slot?>? {
        val ahead = ahead(slots, now)
        val next = ahead.firstOrNull() ?: return null
        return next to ahead.drop(1).firstOrNull { it.start >= next.end }
    }

    /** When what [nowNext] says changes next: the next start or end after [now]. */
    fun nextChange(
        slots: List<Slot>,
        now: Long,
    ): Long? = slots.flatMap { listOf(it.start, it.end) }.filter { it > now }.minOrNull()
}
