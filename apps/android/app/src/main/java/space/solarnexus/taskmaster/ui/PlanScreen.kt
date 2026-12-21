package space.solarnexus.taskmaster.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.quietly
import uniffi.taskmaster_mobile.BlockItem
import uniffi.taskmaster_mobile.CalendarAvailability
import uniffi.taskmaster_mobile.EventItem
import uniffi.taskmaster_mobile.Outcome
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** One entry of the day: a time block of a task, or a calendar event. */
private sealed interface Entry {
    val start: Long

    data class Block(val block: BlockItem) : Entry {
        override val start get() = block.startAt
    }

    data class Event(val event: EventItem) : Entry {
        override val start get() = event.startAt ?: 0
    }
}

/** The plan of a day: time blocks and calendar events by time, with a day switcher. */
@Composable
fun PlanScreen() {
    var dayText by rememberSaveable { mutableStateOf(Session.today().toString()) }
    val day = LocalDate.parse(dayText)
    val c = Theme.colors
    val blocks by rememberRead(dayText) { dayBlocks(dayText, Session.day()) }
    val events by rememberRead(dayText) { dayEvents(dayText, Session.day()) }
    val info by rememberRead { calendarInfo() }
    val session = LocalActions.current.session
    // The server's events: fetched when the plan opens (the core keeps them five minutes).
    LaunchedEffect(Unit) { quietly { session.io { refreshCalendar() } } }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { dayText = day.minusDays(1).toString() }) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, "Day before")
            }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(friendlyDate(dayText), style = MaterialTheme.typography.titleMedium)
                Text(
                    day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.ink2,
                )
            }
            IconButton(onClick = { dayText = day.plusDays(1).toString() }) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, "Day after")
            }
        }
        if (day != Session.today()) {
            TextButton(onClick = { dayText = Session.today().toString() }, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                Text("Back to today")
            }
        }
        val blockList = blocks?.getOrNull().orEmpty()
        val eventList = events?.getOrNull().orEmpty()
        val allDay = eventList.filter { it.startAt == null }
        val entries =
            (blockList.map { Entry.Block(it) } + eventList.filter { it.startAt != null }.map { Entry.Event(it) })
                .sortedBy { it.start }
        val note =
            when (info?.getOrNull()?.availability) {
                CalendarAvailability.ON_DESKTOP -> "Calendar events stay on the desktop that syncs the calendar."
                CalendarAvailability.NOT_CONNECTED -> "The server has no calendar account connected."
                CalendarAvailability.UNSUPPORTED -> "The server is too old to show calendar events."
                else -> null
            }
        if (entries.isEmpty() && allDay.isEmpty()) {
            Message("Nothing planned", note ?: "Plan time for a task from its page.")
            return@Column
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
            if (allDay.isNotEmpty()) {
                item("allday") { SectionLabel("All day") }
                items(allDay, key = { "a:${it.id}" }) { EventRow(it) }
            }
            item("timed") { SectionLabel("Plan") }
            items(entries, key = {
                when (it) {
                    is Entry.Block -> "b:${it.block.id}"
                    is Entry.Event -> "e:${it.event.id}"
                }
            }) { entry ->
                when (entry) {
                    is Entry.Block -> BlockRow(entry.block)
                    is Entry.Event -> EventRow(entry.event)
                }
            }
            if (note != null) {
                item("note") { Text(note, color = c.ink3, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp)) }
            }
        }
    }
}

/** A time block: when, the task, and how it went (changed from its menu). */
@Composable
fun BlockRow(block: BlockItem) {
    val actions = LocalActions.current
    val c = Theme.colors
    var menu by remember { mutableStateOf(false) }
    val now = System.currentTimeMillis()
    val live = block.startAt <= now && now < block.endAt
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .background(if (live) c.blockSoft else c.fill, RoundedCornerShape(10.dp))
            .clickable { actions.openTask(block.taskId) }
            .padding(start = 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(4.dp).padding(vertical = 2.dp).background(c.project(block.projectColor), RoundedCornerShape(2.dp)))
        Column(Modifier.weight(1f).padding(start = 8.dp)) {
            Text("${clock(block.startAt)}–${clock(block.endAt)}", style = MaterialTheme.typography.labelMedium, color = c.ink2)
            Text(
                block.title,
                style = MaterialTheme.typography.bodyLarge,
                color = if (live) c.blockInk else c.ink,
                fontWeight = if (live) FontWeight.Medium else FontWeight.Normal,
                textDecoration = if (block.outcome == Outcome.CANCELLED) TextDecoration.LineThrough else null,
            )
            if (block.outcome != Outcome.PLANNED) {
                Text(outcomeName(block.outcome), style = MaterialTheme.typography.bodySmall, color = c.ink2)
            }
        }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "How it went", tint = c.ink2) }
            DropdownMenu(menu, onDismissRequest = { menu = false }) {
                for (o in Outcome.entries) {
                    DropdownMenuItem(text = { Text(outcomeName(o)) }, onClick = {
                        menu = false
                        actions.run("Marked ${outcomeName(o).lowercase()}") { setBlockOutcome(block.id, o) }
                    })
                }
                DropdownMenuItem(text = { Text("Remove from the plan") }, onClick = {
                    menu = false
                    actions.run("Removed from the plan") { unschedule(block.id) }
                })
            }
        }
    }
}

@Composable
private fun EventRow(event: EventItem) {
    val c = Theme.colors
    val context = LocalContext.current
    val tint = parseHex(event.color) ?: c.ink3
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clickable(enabled = event.link != null) {
                quietly { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(event.link))) }
            }.padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.width(4.dp).padding(vertical = 14.dp).background(tint, RoundedCornerShape(2.dp)))
        Column(Modifier.weight(1f)) {
            val time =
                if (event.startAt != null && event.endAt != null) "${clock(event.startAt!!)}–${clock(event.endAt!!)}" else "All day"
            Text("$time · ${event.calendarName}", style = MaterialTheme.typography.labelMedium, color = c.ink2)
            Text(event.title, style = MaterialTheme.typography.bodyLarge, color = c.ink)
            event.location?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.ink2, maxLines = 1) }
        }
    }
}

fun outcomeName(o: Outcome): String =
    when (o) {
        Outcome.PLANNED -> "Planned"
        Outcome.DONE -> "Done"
        Outcome.WORKED -> "Worked on"
        Outcome.MISSED -> "Missed"
        Outcome.CANCELLED -> "Cancelled"
    }
