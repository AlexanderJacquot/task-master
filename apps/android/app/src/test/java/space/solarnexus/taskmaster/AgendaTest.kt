package space.solarnexus.taskmaster

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.taskmaster_mobile.AgendaItem
import uniffi.taskmaster_mobile.AgendaKind
import java.time.LocalDate
import java.time.ZoneId

class AgendaTest {
    private val nine = Slot("Standup", 9_000, 9_500)
    private val ten = Slot("Write", 10_000, 12_000, taskId = "t1")
    private val overlap = Slot("Call", 11_000, 11_500)
    private val noon = Slot("Lunch", 12_000, 13_000)
    private val day = listOf(nine, ten, overlap, noon)

    @Test
    fun nowNextBeforeTheDay() {
        assertEquals(nine to ten, Agenda.nowNext(day, 8_000))
    }

    @Test
    fun anOverlapIsNotThen() {
        // During "Write", the call inside it is not what comes after it.
        assertEquals(ten to noon, Agenda.nowNext(day, 10_500))
    }

    @Test
    fun theLastOneHasNoThen() {
        assertEquals(noon to null, Agenda.nowNext(day, 12_500))
    }

    @Test
    fun nothingLeft() {
        assertNull(Agenda.nowNext(day, 13_000))
        assertEquals(emptyList<Slot>(), Agenda.ahead(day, 13_000))
    }

    @Test
    fun aheadKeepsWhatIsStillOn() {
        assertEquals(listOf(ten, overlap, noon), Agenda.ahead(day, 11_000))
    }

    @Test
    fun nextChangeIsTheNearestStartOrEnd() {
        assertEquals(9_000L, Agenda.nextChange(day, 8_000))
        assertEquals(11_000L, Agenda.nextChange(day, 10_500))
        assertEquals(11_500L, Agenda.nextChange(day, 11_000))
        assertNull(Agenda.nextChange(day, 13_000))
    }

    private fun item(
        title: String,
        start: Long? = null,
        end: Long? = null,
        closed: Boolean = false,
        continues: Boolean = false,
    ) = AgendaItem(title, AgendaKind.EVENT, title, null, start, end, null, closed, continues)

    @Test
    fun theWidgetKeepsWhatIsStillOn() {
        val trip = item("Trip", continues = true)
        val night = item("Night train", 1_000, 9_700, continues = true)
        val standup = item("Standup", 9_000, 9_500)
        val write = item("Write", 10_000, 12_000)
        val missed = item("Missed", 11_000, 13_000, closed = true)
        val items = listOf(trip, night, standup, write, missed)
        assertEquals(listOf(trip, night, write), Agenda.left(items, 9_600))
        assertEquals(listOf(trip), Agenda.left(items, 12_000))
        assertEquals(listOf(trip, standup, write, missed), Agenda.inMonth(items))
        assertEquals(9_700L, Agenda.nextStartOrEnd(items, 9_600))
        assertNull(Agenda.nextStartOrEnd(items, 13_000))
        // Ends that day, ends later, no time, and not from an earlier day.
        assertEquals(9_700L, Agenda.until(night, 20_000))
        assertNull(Agenda.until(night, 9_700))
        assertNull(Agenda.until(trip, 20_000))
        assertNull(Agenda.until(write, 20_000))
        assertEquals(4 to 0, Agenda.fit(4, 4))
        assertEquals(3 to 3, Agenda.fit(6, 4))
        assertEquals(0 to 2, Agenda.fit(2, 0))
    }

    @Test
    fun calendarSpansCoverTheirDays() {
        val paris = ZoneId.of("Europe/Paris")
        val today = LocalDate.of(2026, 12, 22)
        assertEquals(listOf("2026-12-22"), CalendarSpan.DAY.days(today, paris).map { it.date })
        assertEquals(listOf("2026-12-22", "2026-12-23", "2026-12-24"), CalendarSpan.THREE_DAYS.days(today, paris).map { it.date })
        // Whole weeks from Monday: 30 November to 3 January.
        val month = CalendarSpan.MONTH.days(today, paris)
        assertEquals(35, month.size)
        assertEquals("2026-11-30", month.first().date)
        assertEquals("2027-01-03", month.last().date)
        // The clocks go back on 25 October 2026: that day has 25 hours, and none is lost.
        val october = CalendarSpan.MONTH.days(LocalDate.of(2026, 10, 10), paris)
        val change = october.first { it.date == "2026-10-25" }
        assertEquals(25 * 3_600_000L, change.endAt - change.startAt)
        assertTrue(october.zipWithNext().all { (a, b) -> a.endAt == b.startAt })
        // February 2027 starts on a Monday and ends on a Sunday: four weeks.
        assertEquals(28, CalendarSpan.MONTH.days(LocalDate.of(2027, 2, 10), paris).size)
    }

    @Test
    fun spanKeysAreTheIphones() {
        assertEquals(listOf("day", "three_days", "month"), CalendarSpan.entries.map { it.key })
        assertNull(CalendarSpan.parse("week"))
        assertNull(CalendarSpan.parse(null))
    }
}
