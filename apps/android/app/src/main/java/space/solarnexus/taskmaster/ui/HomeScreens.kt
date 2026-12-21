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
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.Tag
import androidx.compose.material.icons.filled.Today
import androidx.compose.material.icons.filled.ViewKanban
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.EpicItem
import uniffi.taskmaster_mobile.EpicStage
import uniffi.taskmaster_mobile.ListRow
import uniffi.taskmaster_mobile.Navigation
import uniffi.taskmaster_mobile.Scope
import uniffi.taskmaster_mobile.TaskRow
import uniffi.taskmaster_mobile.ViewLayout

/** What was picked for or falls due today: overdue first, then the rest, done ones last. */
@Composable
fun TodayScreen(openPlan: () -> Unit) {
    val rows by rememberRead { list(Scope.Today, Session.day()) }
    val now = System.currentTimeMillis()
    val blocks by rememberRead { dayBlocks(Session.day().today, Session.day()) }
    Loaded(rows) { all ->
        val tasks = all.filterIsInstance<ListRow.Task>().map { it.task }
        val overdue = tasks.filter { it.overdue }
        val rest = tasks.filterNot { it.overdue }
        val open = rest.filterNot { it.stage.closed }
        val done = rest.filter { it.stage.closed }
        val next = blocks?.getOrNull()?.firstOrNull { it.endAt > now }
        if (tasks.isEmpty() && next == null) {
            Message("Nothing for today", "Mark a task for today on its page, or add one with the + button.")
            return@Loaded
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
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
                            if (next.startAt <= now) "Now · until ${clock(next.endAt)}" else "Next · ${clock(next.startAt)}",
                            style = MaterialTheme.typography.labelMedium,
                            color = c.blockInk,
                        )
                        Text(next.title, style = MaterialTheme.typography.titleMedium, color = c.blockInk)
                    }
                }
            }
            section("overdue", "Overdue", "${overdue.size}", overdue, danger = true)
            val detail = if (done.isEmpty()) "${open.size}" else "${open.size} open · ${done.size} done"
            section("today", "Today", detail, open + done)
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
            caption = { task -> "Captured ${ago(task.createdAt)}" },
        )
    }
}

/** Projects with their epics, tags and saved views: where everything else is found. */
@Composable
fun BrowseScreen(open: (Scope, String, Boolean) -> Unit) {
    val nav by rememberRead { navigation(Session.day()) }
    Loaded(nav) { BrowseList(it, open) }
}

@Composable
private fun BrowseList(
    nav: Navigation,
    open: (Scope, String, Boolean) -> Unit,
) {
    val c = Theme.colors
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item("all") {
            Column {
                BrowseRow(Icons.Default.Inbox, "Inbox", "${nav.counts.inbox}") { open(Scope.Inbox, "Inbox", false) }
                BrowseRow(Icons.Default.Today, "Today", "${nav.counts.today}") { open(Scope.Today, "Today", false) }
                BrowseRow(Icons.AutoMirrored.Filled.List, "All tasks", null) { open(Scope.All, "All tasks", false) }
            }
        }
        if (nav.team != null) {
            item("team") { SectionLabel("Team", nav.team!!.name) }
        }
        if (nav.projects.isNotEmpty()) item("projects") { SectionLabel("Projects") }
        for (project in nav.projects) {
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

/** Tasks whose title or description match, as the user types. */
@Composable
fun SearchResults(text: String) {
    if (text.isBlank()) {
        Message("Search tasks", "Type words from a title or description.")
        return
    }
    val found by rememberRead(text) { search(text, Session.day()) }
    Loaded(found) { tasks ->
        if (tasks.isEmpty()) {
            Message("No tasks match", "Try fewer or other words.")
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
