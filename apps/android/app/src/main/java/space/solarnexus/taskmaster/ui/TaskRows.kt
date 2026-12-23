package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.ListRow
import uniffi.taskmaster_mobile.Priority
import uniffi.taskmaster_mobile.Stage
import uniffi.taskmaster_mobile.TaskEdit
import uniffi.taskmaster_mobile.TaskRow

val Stage.closed: Boolean get() = this == Stage.DONE || this == Stage.CANCELLED

/** The round check: an open ring, or filled with a tick once done. */
@Composable
fun CheckMark(
    closed: Boolean,
    tint: Color,
    size: Dp = 22.dp,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier
            .size(size)
            .then(
                if (closed) {
                    Modifier.background(Theme.colors.done, CircleShape)
                } else {
                    Modifier.border(2.dp, tint, CircleShape)
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (closed) Icon(Icons.Default.Check, null, tint = Color.White, modifier = Modifier.size(size * 0.7f))
    }
}

/**
 * A task in a list: the check, the title, and one line of what matters about it (project
 * and epic, due date, estimate, tags, subtasks, assignee, a flag for high priority).
 */
@Composable
fun TaskRowItem(
    task: TaskRow,
    onOpen: () -> Unit,
    onToggle: (() -> Unit)?,
    showProject: Boolean = true,
    showStatus: Boolean = false,
    caption: String? = null,
    onLongClick: (() -> Unit)? = null,
) {
    val c = Theme.colors
    val closed = task.stage.closed
    Row(
        Modifier
            .fillMaxWidth()
            .background(c.ground)
            .combinedClickable(onClick = onOpen, onLongClick = onLongClick)
            .padding(start = if (task.depth > 0u) 36.dp else 4.dp, end = 16.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            Modifier
                .size(48.dp)
                .then(if (onToggle != null) Modifier.clickable(onClick = onToggle) else Modifier)
                .semantics { contentDescription = if (closed) "Reopen ${task.title}" else "Complete ${task.title}" },
            contentAlignment = Alignment.Center,
        ) {
            CheckMark(closed, c.check(task.priority))
        }
        Column(Modifier.weight(1f).padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                // A milestone (ADR 056) has a diamond first: hollow once it is reached.
                buildAnnotatedString {
                    if (task.milestone) {
                        withStyle(SpanStyle(color = if (closed) c.ink3 else c.ink, textDecoration = TextDecoration.None)) {
                            append(if (closed) "◇ " else "◆ ")
                        }
                    }
                    withStyle(SpanStyle(textDecoration = if (closed) TextDecoration.LineThrough else null)) { append(task.title) }
                },
                style = MaterialTheme.typography.bodyLarge,
                color = if (closed) c.ink2 else c.ink,
                modifier = if (task.milestone) Modifier.semantics { contentDescription = "Milestone: ${task.title}" } else Modifier,
            )
            if (caption != null) {
                Text(caption, style = MaterialTheme.typography.bodySmall, color = c.ink2)
            } else {
                Details(task, showProject)
            }
        }
        if (showStatus && task.statusName.isNotEmpty()) {
            val (ground, ink) = c.stage(task.stage)
            Chip(task.statusName, ground, ink, Modifier.padding(top = 14.dp, start = 8.dp))
        }
    }
}

@Composable
private fun Details(
    task: TaskRow,
    showProject: Boolean,
) {
    val c = Theme.colors
    val parts = mutableListOf<Pair<String, Color?>>()
    if (showProject && task.projectName != null) {
        parts += (task.epicName?.let { "${task.projectName} › $it" } ?: task.projectName!!) to null
    } else if (showProject && task.epicName != null) {
        parts += task.epicName!! to null
    }
    task.dueDate?.let { due ->
        val whenText = friendlyDate(due)
        parts += (if (task.overdue) "due $whenText" else whenText) to (if (task.overdue) c.danger else null)
    }
    task.estimateMin?.let { parts += duration(it) to null }
    task.tags.take(2).forEach { parts += "#$it" to null }
    if (task.childCount > 0u) parts += "${task.childDone}/${task.childCount}" to null
    task.assignee?.let { parts += "@$it" to null }
    val flagged = task.priority == Priority.HIGH || task.priority == Priority.URGENT
    if (parts.isEmpty() && !flagged) return
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (showProject && task.projectName != null) {
            Box(Modifier.size(8.dp).background(c.project(task.projectColor), CircleShape))
        }
        Text(
            buildAnnotatedString {
                parts.forEachIndexed { i, (text, color) ->
                    if (i > 0) append(" · ")
                    if (color != null) {
                        withStyle(SpanStyle(color = color, fontWeight = FontWeight.Medium)) { append(text) }
                    } else {
                        append(text)
                    }
                }
                if (flagged) withStyle(SpanStyle(color = c.check(task.priority))) { append(if (parts.isEmpty()) "⚑" else "  ⚑") }
            },
            style = MaterialTheme.typography.bodySmall,
            color = c.ink2,
            maxLines = 2,
        )
    }
}

/** A group heading in a list: its colour, label and count. */
@Composable
fun GroupHeader(
    label: String,
    color: String?,
    count: UInt,
) {
    val c = Theme.colors
    Row(
        Modifier.fillMaxWidth().background(c.ground).padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        parseHex(color)?.let { Box(Modifier.size(8.dp).background(it, CircleShape)) }
        Text(label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = c.ink)
        Text("$count", style = MaterialTheme.typography.bodySmall, color = c.ink2)
    }
}

/**
 * A task in a list, as on the iPhone: tap opens it, the check or a swipe right completes
 * (or reopens) it, a swipe left puts it on today (or takes it off), and a long press opens
 * a menu: complete, today, move to a project (in the Inbox), delete.
 */
@Composable
fun SwipeTaskRow(
    task: TaskRow,
    showProject: Boolean = true,
    showStatus: Boolean = false,
    caption: String? = null,
    inbox: Boolean = false,
) {
    val actions = LocalActions.current
    val haptic = LocalHapticFeedback.current
    val closed = task.stage.closed
    val toggle = {
        if (!closed) haptic.performHapticFeedback(HapticFeedbackType.Confirm)
        actions.run(undo = if (closed) "Reopened" else "Completed") { setDone(task.id, !closed) }
    }
    val today = {
        actions.run(undo = if (task.today) "Taken off today" else "On today") {
            editTask(task.id, listOf(TaskEdit.Today(!task.today)), Session.day())
        }
    }
    var menu by remember { mutableStateOf(false) }
    var filing by remember { mutableStateOf(false) }
    val state = rememberSwipeToDismissBoxState()
    LaunchedEffect(state.currentValue) {
        when (state.currentValue) {
            SwipeToDismissBoxValue.StartToEnd -> toggle()
            SwipeToDismissBoxValue.EndToStart -> today()
            SwipeToDismissBoxValue.Settled -> return@LaunchedEffect
        }
        state.snapTo(SwipeToDismissBoxValue.Settled)
    }
    Box {
        SwipeToDismissBox(
            state = state,
            backgroundContent = {
                val left = state.dismissDirection == SwipeToDismissBoxValue.EndToStart
                Row(
                    Modifier
                        .fillMaxSize()
                        .background(
                            when {
                                left -> Theme.colors.accent
                                closed -> Theme.colors.ink3
                                else -> Theme.colors.done
                            },
                        ).padding(horizontal = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = if (left) Arrangement.End else Arrangement.Start,
                ) {
                    val (icon, label) =
                        when {
                            left -> Icons.Default.WbSunny to (if (task.today) "Not today" else "Today")
                            closed -> Icons.AutoMirrored.Filled.Undo to "Reopen"
                            else -> Icons.Default.Check to "Complete"
                        }
                    Icon(icon, null, tint = Color.White)
                    Spacer(Modifier.width(8.dp))
                    Text(label, color = Color.White, style = MaterialTheme.typography.labelLarge)
                }
            },
        ) {
            TaskRowItem(
                task,
                onOpen = { actions.openTask(task.id) },
                onToggle = toggle,
                showProject = showProject,
                showStatus = showStatus,
                caption = caption,
                onLongClick = { menu = true },
            )
        }
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(
                text = { Text(if (closed) "Reopen" else "Complete") },
                onClick = {
                    menu = false
                    toggle()
                },
            )
            DropdownMenuItem(
                text = { Text(if (task.today) "Take off today" else "Do today") },
                onClick = {
                    menu = false
                    today()
                },
            )
            if (inbox) {
                DropdownMenuItem(
                    text = { Text("Move to a project") },
                    onClick = {
                        menu = false
                        filing = true
                    },
                )
            }
            DropdownMenuItem(
                text = { Text("Delete", color = Theme.colors.danger) },
                onClick = {
                    menu = false
                    actions.run(undo = "Deleted") { deleteTask(task.id) }
                },
            )
        }
    }
    if (filing) ProjectPicker(task, onDone = { filing = false })
}

/** Files a task in a project of its own space (or back in the Inbox), dropping an epic of another project. */
@Composable
fun ProjectPicker(
    task: TaskRow,
    onDone: () -> Unit,
) {
    val actions = LocalActions.current
    val nav by rememberRead { navigation(Session.day()) }
    val projects = nav?.getOrNull()?.projects.orEmpty().filter { it.team == task.team }
    PickerDialog(
        "Move to",
        listOf(Choice<String?>(null, if (task.team) "No project" else "Inbox")) +
            projects.map { Choice<String?>(it.id, "  ".repeat(it.depth.toInt()) + it.name) },
        selected = null,
        onDismiss = onDone,
    ) { id ->
        onDone()
        val name = projects.firstOrNull { it.id == id }?.name ?: "the Inbox"
        actions.run(undo = "Moved to $name") {
            val edits = mutableListOf<TaskEdit>(TaskEdit.Project(id))
            if (task.epicId != null) edits += TaskEdit.Epic(null)
            editTask(task.id, edits, Session.day())
        }
    }
}

/** The rows of a list (groups and tasks), virtualized. */
@Composable
fun TaskList(
    rows: List<ListRow>,
    empty: String,
    emptyDetail: String? = null,
    showProject: Boolean = true,
    showStatus: Boolean = false,
    header: (@Composable () -> Unit)? = null,
    caption: ((TaskRow) -> String?)? = null,
    inbox: Boolean = false,
) {
    if (rows.isEmpty() && header == null) {
        Message(empty, emptyDetail)
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        if (header != null) item("header") { header() }
        if (rows.isEmpty()) item("empty") { Box(Modifier.padding(top = 48.dp)) { Message(empty, emptyDetail) } }
        items(rows, key = { row ->
            when (row) {
                is ListRow.Group -> "g:${row.key}"
                is ListRow.Task -> "t:${row.task.id}"
            }
        }) { row ->
            when (row) {
                is ListRow.Group -> GroupHeader(row.label, row.color, row.count)
                is ListRow.Task -> {
                    SwipeTaskRow(row.task, showProject, showStatus, caption?.invoke(row.task), inbox)
                    HorizontalDivider(Modifier.padding(start = 52.dp), color = Theme.colors.line)
                }
            }
        }
    }
}
