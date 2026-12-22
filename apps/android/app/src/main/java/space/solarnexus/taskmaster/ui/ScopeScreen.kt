package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.BoardColumn
import uniffi.taskmaster_mobile.EpicItem
import uniffi.taskmaster_mobile.EpicStage
import uniffi.taskmaster_mobile.ListRow
import uniffi.taskmaster_mobile.OpenList
import uniffi.taskmaster_mobile.Placement
import uniffi.taskmaster_mobile.ProjectItem
import uniffi.taskmaster_mobile.Scope
import uniffi.taskmaster_mobile.TaskRow

/** How a route names a scope: `inbox`, `today`, `all`, or `project:<id>` and the like. */
fun Scope.route(): String =
    when (this) {
        is Scope.Inbox -> "inbox"
        is Scope.Today -> "today"
        is Scope.All -> "all"
        is Scope.Project -> "project:$id"
        is Scope.Epic -> "epic:$id"
        is Scope.Tag -> "tag:$id"
        is Scope.View -> "view:$id"
    }

fun scopeOf(route: String): Scope {
    val kind = route.substringBefore(':')
    val id = route.substringAfter(':', "")
    return when (kind) {
        "inbox" -> Scope.Inbox
        "today" -> Scope.Today
        "project" -> Scope.Project(id)
        "epic" -> Scope.Epic(id)
        "tag" -> Scope.Tag(id)
        "view" -> Scope.View(id)
        else -> Scope.All
    }
}

/**
 * A project, epic, tag, saved view or All tasks: as a list (a project's grouped by epic,
 * the others by status), or as a board with one column per status, swiped through. The list
 * leaves out completed tasks until asked (kept on the phone, as on the iPhone).
 */
@Composable
fun ScopeScreen(
    scope: Scope,
    startAsBoard: Boolean = false,
) {
    var board by rememberSaveable(scope.route()) { mutableStateOf(startAsBoard) }
    val nav by rememberRead { navigation(Session.day()) }
    val project = (scope as? Scope.Project)?.let { p -> nav?.getOrNull()?.projects?.firstOrNull { it.id == p.id } }
    Column(Modifier.fillMaxSize()) {
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
            SegmentedButton(
                selected = !board,
                onClick = { board = false },
                shape = SegmentedButtonDefaults.itemShape(0, 2),
            ) { Text("List") }
            SegmentedButton(
                selected = board,
                onClick = { board = true },
                shape = SegmentedButtonDefaults.itemShape(1, 2),
            ) { Text("Board") }
        }
        Refreshable {
            if (board) {
                val columns by rememberRead(scope.route()) { board(scope, Session.day()) }
                Loaded(columns) { Board(it) }
            } else {
                val prefs = LocalActions.current.prefs
                val showClosed by prefs.showClosed.collectAsState()
                val rows by rememberRead(scope.route(), showClosed) {
                    if (showClosed) OpenList(list(scope, Session.day()), 0u) else listOpen(scope, Session.day())
                }
                Loaded(rows) { (all, hidden) ->
                    val tasks = all.filterIsInstance<ListRow.Task>().map { it.task }
                    val open = tasks.count { !it.stage.closed }
                    val epics = project?.epics?.count { it.state == EpicStage.ACTIVE } ?: 0
                    val subtitle =
                        "$open open" + if (epics > 0) " · $epics ${if (epics == 1) "epic" else "epics"}" else ""
                    val header = @Composable {
                        ListHeader(
                            subtitle,
                            toggle =
                                when {
                                    hidden > 0u -> "Show $hidden completed"
                                    showClosed && open < tasks.size -> "Hide completed"
                                    else -> null
                                },
                            onToggle = { prefs.setShowClosed(!showClosed) },
                        )
                    }
                    if (project != null) {
                        ProjectList(project, tasks, header)
                    } else {
                        TaskList(
                            all,
                            empty = "No open tasks",
                            emptyDetail = "Tasks you add here show up in this list.",
                            showProject = true,
                            showStatus = scope !is Scope.Inbox && scope !is Scope.Today,
                            header = header,
                            inbox = scope is Scope.Inbox,
                        )
                    }
                }
            }
        }
    }
}

/** What the list holds, and the button that shows or hides its completed tasks. */
@Composable
private fun ListHeader(
    text: String,
    toggle: String?,
    onToggle: () -> Unit,
) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2, modifier = Modifier.weight(1f))
        if (toggle != null) TextButton(onClick = onToggle) { Text(toggle) }
    }
}

/** A project's tasks under its epics (each with how far along it is), then those without one. */
@Composable
private fun ProjectList(
    project: ProjectItem,
    tasks: List<TaskRow>,
    header: @Composable () -> Unit,
) {
    if (tasks.isEmpty()) {
        Column(Modifier.fillMaxSize()) {
            header()
            Message("No open tasks", "Tasks you add to this project show up here.")
        }
        return
    }
    val epics = project.epics.filter { epic -> tasks.any { it.epicId == epic.id } }
    val loose = tasks.filter { task -> task.epicId == null || project.epics.none { it.id == task.epicId } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item("subtitle") { header() }
        for (epic in epics) {
            item("e:${epic.id}") { EpicHeader(epic) }
            val inEpic = tasks.filter { it.epicId == epic.id }
            items(inEpic.size, key = { "t:${inEpic[it].id}" }) { i ->
                SwipeTaskRow(inEpic[i], showProject = false, showStatus = true)
                HorizontalDivider(Modifier.padding(start = 52.dp), color = Theme.colors.line)
            }
        }
        if (loose.isNotEmpty()) {
            item("loose") { SectionLabel(if (project.epics.isEmpty()) "Tasks" else "No epic", "${loose.size}") }
            items(loose.size, key = { "l:${loose[it].id}" }) { i ->
                SwipeTaskRow(loose[i], showProject = false, showStatus = true)
                HorizontalDivider(Modifier.padding(start = 52.dp), color = Theme.colors.line)
            }
        }
    }
}

/** An epic over its tasks: the name, how far along it is, and a thin progress bar. */
@Composable
private fun EpicHeader(epic: EpicItem) {
    val c = Theme.colors
    val total = epic.open + epic.done
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 6.dp)) {
        Row(verticalAlignment = Alignment.Bottom) {
            Text(epic.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            if (total > 0u) Text("${epic.done} of $total done", style = MaterialTheme.typography.bodySmall, color = c.ink2)
        }
        if (total > 0u) {
            LinearProgressIndicator(
                progress = { epic.done.toFloat() / total.toFloat() },
                color = c.done,
                trackColor = c.line,
                modifier = Modifier.fillMaxWidth().padding(top = 6.dp).height(4.dp),
            )
        }
    }
}

/** One status per page, with the neighbours' edges showing. Opens on the first column with cards. */
@Composable
fun Board(columns: List<BoardColumn>) {
    if (columns.isEmpty()) {
        Message("No statuses", "Add statuses on the desktop to use the board.")
        return
    }
    val first = remember { columns.indexOfFirst { it.cards.isNotEmpty() }.coerceAtLeast(0) }
    val pager = rememberPagerState(initialPage = first) { columns.size }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize()) {
        val tabs = rememberLazyListState()
        LaunchedEffect(pager.currentPage) { tabs.animateScrollToItem(pager.currentPage) }
        LazyRow(
            state = tabs,
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            itemsIndexed(columns) { i, column ->
                val selected = pager.currentPage == i
                val c = Theme.colors
                Text(
                    "${column.status.name}  ${column.count}",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) c.accentText else if (column.overLimit) c.danger else c.ink2,
                    maxLines = 1,
                    modifier =
                        Modifier
                            .background(if (selected) c.accentSoft else c.fill, RoundedCornerShape(12.dp))
                            .clickable { scope.launch { pager.animateScrollToPage(i) } }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }
        }
        HorizontalPager(
            pager,
            contentPadding = PaddingValues(horizontal = 16.dp),
            pageSpacing = 12.dp,
            modifier = Modifier.fillMaxSize(),
        ) { page ->
            BoardColumnView(columns[page], columns)
        }
    }
}

/**
 * Where [id] lands when dropped at [index] of [order] (an index from before the move): between
 * the neighbours it ends up with. The same as the iPhone's `placement(of:at:in:)`.
 */
fun placement(
    id: String,
    index: Int,
    order: List<String>,
): Placement {
    val rest = order.filter { it != id }.toMutableList()
    val from = order.indexOf(id).let { if (it < 0) rest.size else it }
    val target = (if (index > from) index - 1 else index).coerceIn(0, rest.size)
    rest.add(target, id)
    return Placement(
        statusId = null,
        afterId = if (target > 0) rest[target - 1] else null,
        beforeId = if (target + 1 < rest.size) rest[target + 1] else null,
    )
}

/** A column: its cards, dragged by their handle to reorder them. */
@Composable
private fun BoardColumnView(
    column: BoardColumn,
    all: List<BoardColumn>,
) {
    val c = Theme.colors
    val actions = LocalActions.current
    val haptic = LocalHapticFeedback.current
    var dragging by remember { mutableStateOf<String?>(null) }
    var offset by remember { mutableFloatStateOf(0f) }
    val heights = remember { mutableMapOf<String, Int>() }
    val spacing = 8.dp
    Column(Modifier.fillMaxSize().background(c.grouped, RoundedCornerShape(14.dp)).padding(8.dp)) {
        Row(
            Modifier.fillMaxWidth().padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            parseHex(column.status.color)?.let { Box(Modifier.size(8.dp).background(it, CircleShape)) }
            Text(column.status.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            val limit = column.status.wipLimit
            Text(
                if (limit != null) "${column.count}/$limit" else "${column.count}",
                style = MaterialTheme.typography.bodySmall,
                color = if (column.overLimit) c.danger else c.ink2,
            )
        }
        if (column.overLimit) {
            Text(
                "Over its work-in-progress limit",
                style = MaterialTheme.typography.bodySmall,
                color = c.danger,
                modifier = Modifier.padding(horizontal = 8.dp),
            )
        }
        if (column.cards.isEmpty()) {
            Text("No tasks", color = c.ink3, modifier = Modifier.padding(12.dp), style = MaterialTheme.typography.bodyMedium)
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(spacing), contentPadding = PaddingValues(bottom = 96.dp)) {
            itemsIndexed(column.cards, key = { _, card -> card.id }) { index, card ->
                val moving = dragging == card.id
                BoardCard(
                    card,
                    column,
                    all,
                    modifier =
                        Modifier
                            .zIndex(if (moving) 1f else 0f)
                            .graphicsLayer {
                                translationY = if (moving) offset else 0f
                                shadowElevation = if (moving) 12f else 0f
                            }.onSizeChanged { heights[card.id] = it.height },
                    handle =
                        Modifier.pointerInput(card.id, column.cards) {
                            detectDragGestures(
                                onDragStart = {
                                    dragging = card.id
                                    offset = 0f
                                    haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                                },
                                onDragEnd = {
                                    val step = (heights[card.id] ?: 1) + spacing.toPx()
                                    val moved = kotlin.math.round(offset / step).toInt()
                                    val to = (index + moved).coerceIn(0, column.cards.size - 1)
                                    dragging = null
                                    offset = 0f
                                    if (to != index) {
                                        // As List.onMove counts: past the card's own place, one further.
                                        val drop = if (to > index) to + 1 else to
                                        val order = column.cards.map { it.id }
                                        actions.quiet { moveTask(card.id, placement(card.id, drop, order)) }
                                    }
                                },
                                onDragCancel = {
                                    dragging = null
                                    offset = 0f
                                },
                            ) { change, amount ->
                                change.consume()
                                offset += amount.y
                            }
                        },
                )
            }
        }
    }
}

/** A card: tap opens it, the check completes it, long-press moves it to another status. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BoardCard(
    task: TaskRow,
    column: BoardColumn,
    all: List<BoardColumn>,
    modifier: Modifier,
    handle: Modifier,
) {
    val actions = LocalActions.current
    val haptic = LocalHapticFeedback.current
    var menu by remember { mutableStateOf(false) }
    val c = Theme.colors
    val closed = task.stage.closed
    Box(modifier) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(c.raised, RoundedCornerShape(10.dp))
                .combinedClickable(onClick = { actions.openTask(task.id) }, onLongClick = { menu = true })
                .padding(start = 4.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(40.dp).clickable {
                    if (!closed) haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                    actions.run(undo = if (closed) "Reopened" else "Completed") { setDone(task.id, !closed) }
                },
                contentAlignment = Alignment.Center,
            ) { CheckMark(closed, c.check(task.priority), size = 20.dp) }
            Column(Modifier.weight(1f).padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(task.title, style = MaterialTheme.typography.bodyMedium, color = if (closed) c.ink2 else c.ink)
                val line =
                    listOfNotNull(
                        task.projectName,
                        task.dueDate?.let { if (task.overdue) "due ${friendlyDate(it)}" else friendlyDate(it) },
                        task.assignee?.let { "@$it" },
                    ).joinToString(" · ")
                if (line.isNotEmpty()) {
                    Text(line, style = MaterialTheme.typography.bodySmall, color = if (task.overdue) c.danger else c.ink2)
                }
            }
            Box(handle.size(44.dp), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.DragHandle, "Drag to reorder", tint = c.ink3)
            }
        }
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            for (other in all) {
                if (other.status.id == column.status.id) continue
                DropdownMenuItem(
                    text = { Text("Move to ${other.status.name}") },
                    onClick = {
                        menu = false
                        // To the top of that column, as on the iPhone.
                        val top = other.cards.firstOrNull { it.id != task.id }?.id
                        actions.run(undo = "Moved to ${other.status.name}") {
                            moveTask(task.id, Placement(statusId = other.status.id, afterId = null, beforeId = top))
                        }
                    },
                )
            }
        }
    }
}
