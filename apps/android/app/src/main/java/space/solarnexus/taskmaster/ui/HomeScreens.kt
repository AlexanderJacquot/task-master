package space.solarnexus.taskmaster.ui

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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Notes
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.Tag
import androidx.compose.material.icons.filled.Today
import androidx.compose.material.icons.filled.ViewKanban
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import space.solarnexus.taskmaster.SearchOrder
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.quietly
import uniffi.taskmaster_mobile.EpicItem
import uniffi.taskmaster_mobile.EpicStage
import uniffi.taskmaster_mobile.ListRow
import uniffi.taskmaster_mobile.Navigation
import uniffi.taskmaster_mobile.NewNoteInput
import uniffi.taskmaster_mobile.NotesOverview
import uniffi.taskmaster_mobile.Priority
import uniffi.taskmaster_mobile.Scope
import uniffi.taskmaster_mobile.Stage
import uniffi.taskmaster_mobile.TaskRow
import uniffi.taskmaster_mobile.ViewLayout

/** A time block or a timed calendar event, as the Now / Next card shows it. */
private data class Slot(val title: String, val start: Long, val end: Long)

/** What was picked for or falls due today: overdue first, then the rest, done ones last. */
@Composable
fun TodayScreen(openPlan: () -> Unit) {
    val actions = LocalActions.current
    val rows by rememberRead { list(Scope.Today, Session.day()) }
    val blocks by rememberRead { dayBlocks(Session.day().today, Session.day()) }
    val events by rememberRead { dayEvents(Session.day().today, Session.day()) }
    // The server's calendar, when the screen opens (the core keeps it five minutes).
    LaunchedEffect(Unit) { quietly { actions.session.io { refreshCalendar() } } }
    val now = System.currentTimeMillis()
    val slots =
        (
            blocks?.getOrNull().orEmpty().map { Slot(it.title, it.startAt, it.endAt) } +
                events?.getOrNull().orEmpty().mapNotNull { e ->
                    if (e.startAt != null && e.endAt != null) Slot(e.title, e.startAt!!, e.endAt!!) else null
                }
        ).filter { it.end > now }.sortedBy { it.start }
    val next = slots.firstOrNull()
    val then = slots.drop(1).firstOrNull { next != null && it.start >= next.end }
    Refreshable {
        Loaded(rows) { all ->
            val tasks = all.filterIsInstance<ListRow.Task>().map { it.task }
            val overdue = tasks.filter { it.overdue }
            val rest = tasks.filterNot { it.overdue }
            val open = rest.filterNot { it.stage.closed }
            val done = rest.filter { it.stage.closed }
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                item("date") {
                    Text(
                        Session.today().format(java.time.format.DateTimeFormatter.ofPattern("EEEE d MMMM", java.util.Locale.getDefault())),
                        style = MaterialTheme.typography.bodyMedium,
                        color = Theme.colors.ink2,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
                if (next != null) {
                    item("now") {
                        val c = Theme.colors
                        Column(
                            Modifier
                                .padding(horizontal = 16.dp, vertical = 8.dp)
                                .fillMaxWidth()
                                .background(c.blockSoft, RoundedCornerShape(14.dp))
                                .clickable(onClick = openPlan)
                                .padding(14.dp),
                        ) {
                            Text(
                                (if (next.start <= now) "Now" else "Next") + " · ${clock(next.start)} – ${clock(next.end)}",
                                style = MaterialTheme.typography.labelMedium,
                                color = c.blockInk,
                            )
                            Text(next.title, style = MaterialTheme.typography.titleMedium, color = c.blockInk)
                            if (then != null) {
                                Text("Then ${clock(then.start)} ${then.title}", style = MaterialTheme.typography.bodySmall, color = c.blockInk)
                            }
                        }
                    }
                }
                if (tasks.isEmpty()) {
                    item("empty") {
                        Box(Modifier.padding(top = 48.dp)) {
                            Message("Nothing for today", "Mark a task for today on its page, or add one with the + button.")
                        }
                    }
                }
                section("overdue", "Overdue", "${overdue.size}", overdue, danger = true)
                val detail = if (done.isEmpty()) "${open.size}" else "${open.size} open · ${done.size} done"
                section("today", "Today", detail, open + done)
            }
        }
    }
}

private fun LazyListScope.section(
    key: String,
    title: String,
    detail: String,
    tasks: List<TaskRow>,
    danger: Boolean = false,
) {
    if (tasks.isEmpty()) return
    item("h:$key") { SectionLabel(title, detail, color = if (danger) Theme.colors.danger else Theme.colors.ink) }
    items(tasks, key = { "$key:${it.id}" }) { task ->
        SwipeTaskRow(task)
        HorizontalDivider(Modifier.padding(start = 52.dp), color = Theme.colors.line)
    }
}

/** Captures not filed yet, newest first, each with when it came in. */
@Composable
fun InboxScreen() {
    val rows by rememberRead { list(Scope.Inbox, Session.day()) }
    Loaded(rows) {
        TaskList(
            it,
            empty = "Inbox zero",
            emptyDetail = "What you capture without a project lands here.",
            caption = { task -> inboxCaption(task) },
            inbox = true,
        )
    }
}

/** "Captured 08:12 · #tag · due Friday", as on the iPhone: when it came in, then what it has. */
private fun inboxCaption(task: TaskRow): String {
    val created = java.time.Instant.ofEpochMilli(task.createdAt).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
    val captured = if (created == Session.today()) clock(task.createdAt) else friendlyDate(created.toString())
    val parts = mutableListOf("Captured $captured")
    task.tags.take(2).forEach { parts += "#$it" }
    task.dueDate?.let { parts += if (task.overdue) "due ${friendlyDate(it)}" else friendlyDate(it) }
    return parts.joinToString(" · ")
}

/** Projects with their epics, tags and saved views: where everything else is found. */
@Composable
fun BrowseScreen(open: (Scope, String, Boolean) -> Unit) {
    val nav by rememberRead { navigation(Session.day()) }
    val notes by rememberRead { notes() }
    Refreshable { Loaded(nav) { BrowseList(it, notes?.getOrNull(), open) } }
}

@Composable
private fun BrowseList(
    nav: Navigation,
    notes: NotesOverview?,
    open: (Scope, String, Boolean) -> Unit,
) {
    val c = Theme.colors
    val actions = LocalActions.current
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item("all") {
            Column {
                BrowseRow(Icons.Default.Inbox, "Inbox", "${nav.counts.inbox}") { open(Scope.Inbox, "Inbox", false) }
                BrowseRow(Icons.Default.Today, "Today", "${nav.counts.today}") { open(Scope.Today, "Today", false) }
                BrowseRow(Icons.AutoMirrored.Filled.List, "All tasks", null) { open(Scope.All, "All tasks", false) }
            }
        }
        item("projects") { SectionLabel("Projects") }
        for (project in nav.projects.filter { !it.team }) {
            item("p:${project.id}") {
                BrowseRow(
                    dot = c.project(project.color),
                    title = project.name,
                    count = "${project.open}".takeIf { project.open > 0u },
                    indent = project.depth.toInt(),
                    badge = if (project.team) "Team" else null,
                ) { open(Scope.Project(project.id), project.name, false) }
            }
            items(project.epics.filter { it.state == EpicStage.ACTIVE }, key = { "e:${it.id}" }) { epic ->
                EpicRow(epic, project.depth.toInt() + 1, open)
            }
        }
        item("newproject") {
            BrowseRow(Icons.Default.Add, "New project", null, tint = c.accent) { actions.go("newproject") }
        }
        if (nav.team != null) {
            item("team") { SectionLabel("Team", nav.team!!.name) }
            val team = nav.projects.filter { it.team }
            if (team.isEmpty()) {
                item("noteam") { Text("No team projects yet", color = c.ink2, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) }
            }
            items(team, key = { "tp:${it.id}" }) { project ->
                BrowseRow(
                    dot = c.project(project.color),
                    title = project.name,
                    count = "${project.open}".takeIf { project.open > 0u },
                    indent = project.depth.toInt(),
                ) { open(Scope.Project(project.id), project.name, false) }
            }
        }
        if (notes != null) {
            item("notes") { SectionLabel("Notes") }
            item("allnotes") {
                BrowseRow(Icons.AutoMirrored.Filled.Notes, "All notes", "${notes.notes.size}") { actions.go("notes") }
            }
            items(notes.folders, key = { "nf:${it.id}" }) { folder ->
                BrowseRow(Icons.Default.Folder, folder.name, "${folder.count}") {
                    actions.go("notes/${folder.id}?title=${android.net.Uri.encode(folder.name)}")
                }
            }
            item("newnote") {
                BrowseRow(Icons.Default.Add, "New note", null, tint = c.accent) {
                    actions.quietThen({ createNote(NewNoteInput(title = "", body = "", folderId = null, taskId = null)) }) {
                        actions.openNote(it, true)
                    }
                }
            }
        }
        val loose = nav.looseEpics.filter { it.state == EpicStage.ACTIVE }
        if (loose.isNotEmpty()) {
            item("epics") { SectionLabel("Epics") }
            items(loose, key = { "le:${it.id}" }) { epic -> EpicRow(epic, 0, open) }
        }
        if (nav.views.isNotEmpty()) {
            item("views") { SectionLabel("Views") }
            items(nav.views, key = { "v:${it.id}" }) { view ->
                val board = view.layout == ViewLayout.BOARD
                BrowseRow(if (board) Icons.Default.ViewKanban else Icons.AutoMirrored.Filled.List, view.name, null) {
                    open(Scope.View(view.id), view.name, board)
                }
            }
        }
        if (nav.tags.isNotEmpty()) {
            item("tags") { SectionLabel("Tags") }
            items(nav.tags, key = { "t:${it.id}" }) { tag ->
                BrowseRow(Icons.Default.Tag, tag.name, "${tag.open}".takeIf { tag.open > 0u }, tint = parseHex(tag.color)) {
                    open(Scope.Tag(tag.id), "#${tag.name}", false)
                }
            }
        }
    }
}

@Composable
private fun EpicRow(
    epic: EpicItem,
    indent: Int,
    open: (Scope, String, Boolean) -> Unit,
) {
    BrowseRow(
        dot = parseHex(epic.color) ?: Theme.colors.ink3,
        title = epic.name,
        count = "${epic.done}/${epic.open + epic.done}",
        indent = indent,
        small = true,
    ) { open(Scope.Epic(epic.id), epic.name, false) }
}

@Composable
private fun BrowseRow(
    icon: ImageVector? = null,
    title: String,
    count: String?,
    dot: Color? = null,
    indent: Int = 0,
    small: Boolean = false,
    badge: String? = null,
    tint: Color? = null,
    onClick: () -> Unit,
) {
    val c = Theme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(start = 16.dp + 20.dp * indent, end = 16.dp, top = if (small) 9.dp else 13.dp, bottom = if (small) 9.dp else 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
            if (icon != null) Icon(icon, null, tint = tint ?: c.ink2)
            if (dot != null) Box(Modifier.size(if (small) 8.dp else 10.dp).background(dot, CircleShape))
        }
        Text(
            title,
            style = if (small) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge,
            color = c.ink,
            fontWeight = if (small) FontWeight.Normal else FontWeight.Medium,
            modifier = Modifier.weight(1f),
            maxLines = 1,
        )
        if (badge != null) Chip(badge, c.accentSoft, c.accentText)
        if (count != null) Text(count, style = MaterialTheme.typography.bodySmall, color = c.ink2)
    }
}

/**
 * Tasks whose title or description match, as the user types, sorted as the person picked and
 * without the completed ones if asked (both kept on the phone, as on the iPhone).
 */
@Composable
fun SearchResults(text: String) {
    val prefs = LocalActions.current.prefs
    val order by prefs.searchOrder.collectAsState()
    val hideClosed by prefs.hideClosed.collectAsState()
    Column(Modifier.fillMaxSize()) {
        SearchOptions(order, hideClosed)
        if (text.isBlank()) {
            Message("Search tasks", "Type words from a title or description.")
            return@Column
        }
        val found by rememberRead(text, order, hideClosed) { arrange(search(text, Session.day()), order, hideClosed) }
        Loaded(found) { tasks ->
            if (tasks.isEmpty()) {
                Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Message("No tasks match", "Try fewer or other words.")
                }
                if (hideClosed) {
                    androidx.compose.material3.TextButton(onClick = { prefs.setHideClosed(false) }) { Text("Show completed") }
                }
            } else {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                    items(tasks, key = { it.id }) { task ->
                        SwipeTaskRow(task, showStatus = true)
                        HorizontalDivider(Modifier.padding(start = 52.dp), color = Theme.colors.line)
                    }
                }
            }
        }
    }
}

/** The sort menu and the "hide completed" switch over the results. */
@Composable
fun SearchOptions(
    order: SearchOrder,
    hideClosed: Boolean,
) {
    val prefs = LocalActions.current.prefs
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box {
            androidx.compose.material3.AssistChip(
                onClick = { menu = true },
                label = { Text("Sort: ${order.label}") },
                leadingIcon = { Icon(Icons.AutoMirrored.Filled.Sort, null) },
            )
            androidx.compose.material3.DropdownMenu(menu, onDismissRequest = { menu = false }) {
                for (o in SearchOrder.entries) {
                    androidx.compose.material3.DropdownMenuItem(
                        text = { Text(o.label) },
                        onClick = {
                            menu = false
                            prefs.setSearchOrder(o)
                        },
                    )
                }
            }
        }
        androidx.compose.material3.FilterChip(
            selected = hideClosed,
            onClick = { prefs.setHideClosed(!hideClosed) },
            label = { Text("Hide completed") },
        )
    }
}

/** Filters and sorts the core's best matches; ties keep the best match first (as on the iPhone). */
fun arrange(
    tasks: List<TaskRow>,
    order: SearchOrder,
    hideClosed: Boolean,
): List<TaskRow> {
    val kept = if (hideClosed) tasks.filterNot { it.stage.closed } else tasks
    val stageRank = { s: Stage ->
        when (s) {
            Stage.IN_PROGRESS -> 0
            Stage.TODO -> 1
            Stage.BACKLOG -> 2
            Stage.DONE -> 3
            Stage.CANCELLED -> 4
        }
    }
    val priorityRank = { p: Priority ->
        when (p) {
            Priority.URGENT -> 0
            Priority.HIGH -> 1
            Priority.NORMAL -> 2
            Priority.LOW -> 3
        }
    }
    // sortedWith is stable, so equal ones keep the core's order (best match first).
    return when (order) {
        SearchOrder.RELEVANCE -> kept
        SearchOrder.STATUS -> kept.sortedBy { stageRank(it.stage) }
        SearchOrder.PRIORITY -> kept.sortedBy { priorityRank(it.priority) }
        SearchOrder.DUE -> kept.sortedBy { it.dueDate ?: "~" }
        SearchOrder.RECENT -> kept.sortedByDescending { it.createdAt }
    }
}
