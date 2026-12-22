package space.solarnexus.taskmaster

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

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
}
