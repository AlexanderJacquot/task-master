package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.BoardColumn
import uniffi.taskmaster_mobile.Placement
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
 * A project, epic, tag, saved view or All tasks: as a list grouped by status, or as a
 * board with one column per status, swiped through.
 */
@Composable
fun ScopeScreen(
    scope: Scope,
    startAsBoard: Boolean = false,
) {
    var board by rememberSaveable(scope.route()) { mutableStateOf(startAsBoard) }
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
        if (board) {
            val columns by rememberRead(scope.route()) { board(scope, Session.day()) }
            Loaded(columns) { Board(it) }
        } else {
            val rows by rememberRead(scope.route()) { list(scope, Session.day()) }
            Loaded(rows) {
                TaskList(
                    it,
                    empty = "Nothing here",
                    emptyDetail = "Tasks you add here show up in this list.",
                    showProject = scope !is Scope.Project,
                    showStatus = scope !is Scope.Inbox && scope !is Scope.Today,
                )
            }
        }
    }
}

/** One status per page, with the neighbours' edges showing. */
@Composable
fun Board(columns: List<BoardColumn>) {
    if (columns.isEmpty()) {
        Message("No statuses", "Add statuses on the desktop to use the board.")
        return
    }
    val pager = rememberPagerState { columns.size }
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
                    color = if (selected) c.accentText else c.ink2,
                    maxLines = 1,
                    modifier =
                        Modifier
                            .background(if (selected) c.accentSoft else c.fill, RoundedCornerShape(12.dp))
                            .combinedClickable(onClick = { scope.launch { pager.animateScrollToPage(i) } })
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

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BoardColumnView(
    column: BoardColumn,
    all: List<BoardColumn>,
) {
    val c = Theme.colors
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
        if (column.cards.isEmpty()) {
            Text("No tasks", color = c.ink3, modifier = Modifier.padding(12.dp), style = MaterialTheme.typography.bodyMedium)
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(bottom = 96.dp)) {
            items(column.cards, key = { it.id }) { card -> BoardCard(card, column, all) }
        }
    }
}

/** A card: tap to open, long-press to move it to another status. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BoardCard(
    task: TaskRow,
    column: BoardColumn,
    all: List<BoardColumn>,
) {
    val actions = LocalActions.current
    var menu by remember { mutableStateOf(false) }
    val c = Theme.colors
    Box {
        Column(
            Modifier
                .fillMaxWidth()
                .background(c.raised, RoundedCornerShape(10.dp))
                .combinedClickable(onClick = { actions.openTask(task.id) }, onLongClick = { menu = true })
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(task.title, style = MaterialTheme.typography.bodyMedium, color = c.ink)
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
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            for (other in all) {
                if (other.status.id == column.status.id) continue
                DropdownMenuItem(
                    text = { Text("Move to ${other.status.name}") },
                    onClick = {
                        menu = false
                        actions.run(undo = "Moved to ${other.status.name}") {
                            moveTask(task.id, Placement(statusId = other.status.id, afterId = null, beforeId = null))
                        }
                    },
                )
            }
        }
    }
}
