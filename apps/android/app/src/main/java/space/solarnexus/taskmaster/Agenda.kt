package space.solarnexus.taskmaster

import uniffi.taskmaster_mobile.BlockItem
import uniffi.taskmaster_mobile.EventItem

/**
 * One thing on the day's plan: a time block (with its task) or a timed calendar event.
 * The Today card and the Calendar widget show these.
 */
data class Slot(
    val title: String,
    val start: Long,
    val end: Long,
    val taskId: String? = null,
)

object Agenda {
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
