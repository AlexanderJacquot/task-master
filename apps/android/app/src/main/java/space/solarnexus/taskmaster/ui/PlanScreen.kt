package space.solarnexus.taskmaster.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Timelapse
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import java.time.DayOfWeek
import java.time.ZoneId
import java.time.format.TextStyle
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import kotlinx.coroutines.delay
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.quietly
import uniffi.taskmaster_mobile.BlockItem
import uniffi.taskmaster_mobile.CalendarAvailability
import uniffi.taskmaster_mobile.EventItem
import uniffi.taskmaster_mobile.ListRow
import uniffi.taskmaster_mobile.Outcome
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import uniffi.taskmaster_mobile.Scope
import uniffi.taskmaster_mobile.TaskRow

private const val HOUR_DP = 56
private const val GUTTER_DP = 52
private const val MINUTE_MS = 60_000L

/** A block or a timed event, placed on the timeline: side by side where they overlap. */
private data class Placed(
    val key: String,
    val block: BlockItem?,
    val event: EventItem?,
    val start: Long,
    val end: Long,
    var column: Int = 0,
    var columns: Int = 1,
)

/** Columns for overlapping items (greedy, per cluster), as on the iPhone. */
private fun layout(
    blocks: List<BlockItem>,
    events: List<EventItem>,
): List<Placed> {
    val items =
        (
            blocks.map { Placed("b:${it.id}", it, null, it.startAt, it.endAt) } +
                events.mapNotNull { e ->
                    val s = e.startAt
                    val en = e.endAt
                    if (s != null && en != null) Placed("e:${e.id}", null, e, s, en) else null
                }
        ).sortedBy { it.start }
    var cluster = mutableListOf<Placed>()
    var clusterEnd = Long.MIN_VALUE
    val columnEnds = mutableListOf<Long>()
    fun close() {
        cluster.forEach { it.columns = maxOf(columnEnds.size, 1) }
        cluster = mutableListOf()
        columnEnds.clear()
    }
    for (item in items) {
        if (item.start >= clusterEnd) close()
        val free = columnEnds.indexOfFirst { it <= item.start }
        if (free >= 0) {
            item.column = free
            columnEnds[free] = item.end
        } else {
            item.column = columnEnds.size
            columnEnds += item.end
        }
        cluster += item
        clusterEnd = maxOf(clusterEnd, item.end)
    }
    close()
    return items
}

/**
 * One day: a week strip to pick it, the all-day events and (on today) the tasks still to plan,
 * then a timeline of calendar events and time blocks. Long-press a block and drag it to move it
 * by quarter hours; its menu records how it went, makes it 15 minutes longer or shorter, or takes
 * it off. On today a line marks now.
 */
@Composable
fun PlanScreen(
    /** A day to go to (a widget's link), until [shown] says it is there. */
    date: String? = null,
    shown: () -> Unit = {},
) {
    var dayText by rememberSaveable { mutableStateOf(date ?: Session.today().toString()) }
    LaunchedEffect(date) {
        if (date != null) {
            dayText = date
            shown()
        }
    }
    val day = LocalDate.parse(dayText)
    val isToday = day == Session.today()
    val c = Theme.colors
    val blocks by rememberRead(dayText) { dayBlocks(dayText, Session.day()) }
    val events by rememberRead(dayText) { dayEvents(dayText, Session.day()) }
    val todayRows by rememberRead { list(Scope.Today, Session.day()) }
    val info by rememberRead { calendarInfo() }
    val session = LocalActions.current.session
    var toPlan by remember { mutableStateOf(false) }
    var planning by remember { mutableStateOf<TaskRow?>(null) }
    LaunchedEffect(Unit) { quietly { session.io { refreshCalendar() } } }
    val blockList = blocks?.getOrNull().orEmpty()
    val eventList = events?.getOrNull().orEmpty()
    val allDay = eventList.filter { it.startAt == null }
    val planned = blockList.map { it.taskId }.toSet()
    val unplanned =
        if (!isToday) {
            emptyList()
        } else {
            todayRows?.getOrNull().orEmpty().filterIsInstance<ListRow.Task>().map { it.task }
                .filter { !it.stage.closed && it.id !in planned }
        }
    val note =
        when (info?.getOrNull()?.availability) {
            CalendarAvailability.ON_DESKTOP -> "A desktop runs the calendar sync, so its events stay there."
            CalendarAvailability.NOT_CONNECTED -> "The server has no calendar connected."
            CalendarAvailability.UNSUPPORTED -> "This server is too old to share calendar events."
            CalendarAvailability.AVAILABLE -> info?.getOrNull()?.lastError?.let { "Calendar not refreshed: $it" }
            else -> null
        }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                day.format(DateTimeFormatter.ofPattern("EEEE d MMMM", LocalConfiguration.current.locales[0])),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f),
            )
            if (!isToday) TextButton(onClick = { dayText = Session.today().toString() }) { Text("Today") }
        }
        WeekStrip(day, Session.today()) { dayText = it.toString() }
        if (allDay.isNotEmpty() || unplanned.isNotEmpty() || note != null) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (allDay.isNotEmpty()) {
                        Text("all-day", style = MaterialTheme.typography.labelSmall, color = c.ink2, modifier = Modifier.width(48.dp))
                        LazyRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(allDay, key = { it.id }) { event ->
                                Text(
                                    event.title,
                                    style = MaterialTheme.typography.labelMedium,
                                    maxLines = 1,
                                    modifier =
                                        Modifier
                                            .background((parseHex(event.color) ?: c.ink3).copy(alpha = 0.22f), RoundedCornerShape(7.dp))
                                            .padding(horizontal = 9.dp, vertical = 5.dp),
                                )
                            }
                        }
                    } else {
                        Box(Modifier.weight(1f))
                    }
                    if (unplanned.isNotEmpty()) {
                        AssistChip(
                            onClick = { toPlan = true },
                            label = { Text("${unplanned.size} to plan") },
                            leadingIcon = { Icon(Icons.Default.Inbox, null, Modifier.size(18.dp)) },
                        )
                    }
                }
                note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.ink2) }
            }
        }
        HorizontalDivider(color = c.line)
        Refreshable {
            Timeline(day, isToday, blockList, eventList)
        }
    }
    if (toPlan) {
        UnplannedSheet(unplanned, onDismiss = { toPlan = false }) {
            toPlan = false
            planning = it
        }
    }
    planning?.let { task -> PlanDialog(task.id, task.estimateMin?.toInt() ?: 60) { planning = null } }
}

/** Seven days, Monday first, around the shown one. Swipe sideways for the week before or after. */
@Composable
private fun WeekStrip(
    shown: LocalDate,
    today: LocalDate,
    pick: (LocalDate) -> Unit,
) {
    val c = Theme.colors
    val monday = shown.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    var swiped by remember { mutableFloatStateOf(0f) }
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .pointerInput(shown) {
                detectHorizontalDragGestures(
                    onDragEnd = {
                        if (swiped < -120) pick(shown.plusDays(7)) else if (swiped > 120) pick(shown.minusDays(7))
                        swiped = 0f
                    },
                ) { _, amount -> swiped += amount }
            },
    ) {
        for (i in 0L until 7L) {
            val d = monday.plusDays(i)
            val selected = d == shown
            val isToday = d == today
            Column(
                Modifier
                    .weight(1f)
                    .clickable { pick(d) }
                    .padding(vertical = 4.dp)
                    .semantics {
                        contentDescription = d.format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.getDefault()))
                        this.selected = selected
                    },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    d.dayOfWeek.getDisplayName(TextStyle.SHORT, LocalConfiguration.current.locales[0]),
                    style = MaterialTheme.typography.labelSmall,
                    color = c.ink2,
                )
                Box(
                    Modifier.size(34.dp).background(if (selected) c.accent else Color.Transparent, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        "${d.dayOfMonth}",
                        color = if (selected) Color.White else if (isToday) c.accentText else c.ink,
                        fontWeight = if (selected || isToday) FontWeight.SemiBold else FontWeight.Normal,
                    )
                }
            }
        }
    }
}

/** The 24 hours of the day with the events and blocks on them, scrolled to now (or 08:00). */
@Composable
private fun Timeline(
    day: LocalDate,
    isToday: Boolean,
    blocks: List<BlockItem>,
    events: List<EventItem>,
) {
    val c = Theme.colors
    val density = LocalDensity.current
    val dayStart = day.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    val dayEnd = dayStart + 24 * 60 * MINUTE_MS
    val scroll = rememberScrollState()
    val hourPx = with(density) { HOUR_DP.dp.toPx() }
    LaunchedEffect(day) {
        val hour = if (isToday) maxOf(java.time.LocalTime.now().hour - 1, 0) else 8
        scroll.scrollTo((hour * hourPx).toInt())
    }
    fun y(ms: Long): Dp = (HOUR_DP * (ms - dayStart) / (60.0 * MINUTE_MS)).dp
    val placed = layout(blocks, events)
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(isToday) {
        while (isToday) {
            delay(60_000)
            now = System.currentTimeMillis()
        }
    }
    Box(Modifier.fillMaxSize().verticalScroll(scroll).padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 96.dp)) {
        Column {
            for (h in 0 until 24) {
                Row(Modifier.height(HOUR_DP.dp), verticalAlignment = Alignment.Top) {
                    Text(
                        "%02d:00".format(h),
                        style = MaterialTheme.typography.labelSmall,
                        color = c.ink2,
                        modifier = Modifier.width((GUTTER_DP - 8).dp).offset(y = (-7).dp),
                    )
                    Box(Modifier.padding(start = 8.dp).fillMaxWidth().height(1.dp).background(c.line))
                }
            }
        }
        BoxWithConstraints(Modifier.fillMaxWidth().height((HOUR_DP * 24).dp)) {
            val width = maxWidth - GUTTER_DP.dp
            for (item in placed) {
                val start = maxOf(item.start, dayStart)
                val end = minOf(maxOf(item.end, start + 15 * MINUTE_MS), dayEnd)
                val top = y(start)
                val height = maxOf(y(end) - top - 2.dp, 22.dp)
                val col = width / item.columns
                Box(
                    Modifier
                        .offset(x = GUTTER_DP.dp + col * item.column, y = top)
                        .width(col - 3.dp)
                        .height(height),
                ) {
                    if (item.block != null) {
                        TimelineBlock(item.block, height, hourPx)
                    } else if (item.event != null) {
                        TimelineEvent(item.event, height)
                    }
                }
            }
            if (isToday && now in dayStart until dayEnd) {
                Row(
                    Modifier.offset(x = (GUTTER_DP - 4).dp, y = y(now) - 4.5.dp).width(width + 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(9.dp).background(c.danger, CircleShape))
                    Box(Modifier.weight(1f).height(2.dp).background(c.danger))
                }
            }
        }
    }
}

/** A time block on the timeline: tap opens the task, long-press and drag moves it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TimelineBlock(
    block: BlockItem,
    height: Dp,
    hourPx: Float,
) {
    val actions = LocalActions.current
    val haptic = LocalHapticFeedback.current
    val c = Theme.colors
    var menu by remember { mutableStateOf(false) }
    var drag by remember { mutableFloatStateOf(0f) }
    var dragging by remember { mutableStateOf(false) }
    val quarterPx = hourPx / 4
    val compact = height < 44.dp
    fun shift(minutes: Long) =
        actions.quiet { moveBlock(block.id, block.startAt + minutes * MINUTE_MS, block.endAt + minutes * MINUTE_MS) }
    fun resize(minutes: Long) = actions.quiet { moveBlock(block.id, block.startAt, block.endAt + minutes * MINUTE_MS) }
    val icon =
        when (block.outcome) {
            Outcome.DONE -> Icons.Default.CheckCircle
            Outcome.WORKED -> Icons.Default.Timelapse
            Outcome.MISSED -> Icons.Default.Cancel
            else -> Icons.Default.RadioButtonUnchecked
        }
    Box(
        Modifier
            .fillMaxSize()
            .zIndex(if (dragging) 1f else 0f)
            .graphicsLayer {
                translationY = drag
                shadowElevation = if (dragging) 16f else 0f
                scaleX = if (dragging) 1.02f else 1f
                scaleY = if (dragging) 1.02f else 1f
            }.background(c.blockSoft, RoundedCornerShape(8.dp))
            .then(if (block.outcome == Outcome.MISSED) Modifier.border(1.dp, c.danger.copy(alpha = 0.6f), RoundedCornerShape(8.dp)) else Modifier)
            .pointerInput(block.id, block.startAt) {
                detectDragGesturesAfterLongPress(
                    onDragStart = {
                        dragging = true
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    },
                    onDragEnd = {
                        val quarters = kotlin.math.round(drag / quarterPx).toLong()
                        dragging = false
                        drag = 0f
                        if (quarters != 0L) shift(quarters * 15)
                    },
                    onDragCancel = {
                        dragging = false
                        drag = 0f
                    },
                ) { change, amount ->
                    change.consume()
                    val before = kotlin.math.round(drag / quarterPx)
                    drag += amount.y
                    if (kotlin.math.round(drag / quarterPx) != before) {
                        haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    }
                }
            }.combinedClickable(onClick = { actions.openTask(block.taskId) }, onLongClick = { menu = true })
            .semantics {
                contentDescription = "${block.title}, ${clock(block.startAt)} to ${clock(block.endAt)}"
                customActions =
                    listOf(
                        CustomAccessibilityAction("15 min later") {
                            shift(15)
                            true
                        },
                        CustomAccessibilityAction("15 min earlier") {
                            shift(-15)
                            true
                        },
                    )
            }.padding(horizontal = 10.dp, vertical = if (compact) 2.dp else 7.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = if (compact) Alignment.CenterVertically else Alignment.Top) {
            Icon(icon, null, tint = c.blockInk, modifier = Modifier.size(16.dp))
            val moved = kotlin.math.round(drag / quarterPx).toLong() * 15 * MINUTE_MS
            val time = "${clock(block.startAt + moved)} – ${clock(block.endAt + moved)}"
            if (compact) {
                Text(block.title, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = c.blockInk, maxLines = 1)
                Text(clock(block.startAt + moved), style = MaterialTheme.typography.labelSmall, color = c.blockInk)
            } else {
                Column {
                    Text(block.title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = c.blockInk, maxLines = 2)
                    Text(time, style = MaterialTheme.typography.labelSmall, color = c.blockInk)
                }
            }
        }
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            val pick = { o: Outcome, word: String ->
                menu = false
                actions.run("Marked $word") { setBlockOutcome(block.id, o) }
            }
            DropdownMenuItem(text = { Text("Done") }, onClick = { pick(Outcome.DONE, "done") })
            DropdownMenuItem(text = { Text("Worked on it") }, onClick = { pick(Outcome.WORKED, "worked on") })
            DropdownMenuItem(text = { Text("Missed") }, onClick = { pick(Outcome.MISSED, "missed") })
            if (block.outcome != Outcome.PLANNED) {
                DropdownMenuItem(text = { Text("Planned") }, onClick = { pick(Outcome.PLANNED, "planned") })
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text("15 min longer") }, onClick = {
                menu = false
                resize(15)
            })
            if (block.endAt - block.startAt > 15 * MINUTE_MS) {
                DropdownMenuItem(text = { Text("15 min shorter") }, onClick = {
                    menu = false
                    resize(-15)
                })
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text("Take off the plan", color = c.danger) }, onClick = {
                menu = false
                actions.run("Removed from the plan") { unschedule(block.id) }
            })
        }
    }
}

/** A calendar event on the timeline, in its calendar's colour; read-only. */
@Composable
private fun TimelineEvent(
    event: EventItem,
    height: Dp,
) {
    val c = Theme.colors
    val context = LocalContext.current
    val tint = parseHex(event.color) ?: c.ink3
    Row(
        Modifier
            .fillMaxSize()
            .background(tint.copy(alpha = 0.18f), RoundedCornerShape(8.dp))
            .clickable(enabled = event.link != null) {
                quietly { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(event.link))) }
            },
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(tint, RoundedCornerShape(2.dp)))
        Column(Modifier.padding(horizontal = 8.dp, vertical = if (height < 44.dp) 2.dp else 6.dp)) {
            Text(event.title, style = MaterialTheme.typography.labelMedium, color = c.ink, maxLines = if (height < 44.dp) 1 else 2)
            if (height >= 44.dp && event.startAt != null && event.endAt != null) {
                Text("${clock(event.startAt!!)} – ${clock(event.endAt!!)}", style = MaterialTheme.typography.labelSmall, color = c.ink2)
            }
        }
    }
}

/** Today's open tasks with no time planned: tap one to plan it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UnplannedSheet(
    tasks: List<TaskRow>,
    onDismiss: () -> Unit,
    pick: (TaskRow) -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Text("To plan", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 16.dp))
        LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
            items(tasks, key = { it.id }) { task ->
                Row(
                    Modifier.fillMaxWidth().clickable { pick(task) }.padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(task.title)
                        task.projectName?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2) }
                    }
                    task.estimateMin?.let { Text(duration(it), style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2) }
                }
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
