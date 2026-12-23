package space.solarnexus.taskmaster.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.NoteAdd
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Photo
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Attachments
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.NewNoteInput
import uniffi.taskmaster_mobile.NewTaskInput
import uniffi.taskmaster_mobile.Navigation
import uniffi.taskmaster_mobile.Priority
import uniffi.taskmaster_mobile.StatusItem
import uniffi.taskmaster_mobile.TaskDetail
import uniffi.taskmaster_mobile.TaskEdit
import java.time.LocalDate
import java.time.ZoneId

private enum class Picker { Status, Priority, Due, Project, Epic, Tags, Estimate, Assignee, Title, Description, Plan, Delete }

/** A task in full: its fields to change, description, subtasks, files, plan and history. */
@Composable
fun TaskDetailScreen(
    id: String,
    onDeleted: () -> Unit,
) {
    val detail by rememberRead(id) { task(id, Session.day()) }
    val nav by rememberRead { navigation(Session.day()) }
    Loaded(detail) { task ->
        val navigation = nav?.getOrNull()
        if (navigation == null) {
            Loaded<Unit>(null) {}
        } else {
            TaskDetailBody(task, navigation, onDeleted)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskDetailBody(
    task: TaskDetail,
    nav: Navigation,
    onDeleted: () -> Unit,
) {
    val actions = LocalActions.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val c = Theme.colors
    val row = task.row
    val id = row.id
    var picker by remember { mutableStateOf<Picker?>(null) }
    fun edit(
        undo: String,
        vararg edits: TaskEdit,
    ) = actions.run(undo) { editTask(id, edits.toList(), Session.day()) }

    // A team task takes the team's members and spaces; a personal one the user's. Its columns
    // (its project's own steps, or the shared ones) come with it.
    val statuses: List<StatusItem> = task.statuses
    val projects = nav.projects.filter { it.team == row.team }
    val project = nav.projects.firstOrNull { it.id == task.projectId }
    val epics = (project?.epics ?: nav.looseEpics).filter { it.team == row.team }
    val tags = nav.tags.filter { it.team == row.team }

    val attach =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) {
                val (file, name) = Attachments.copyIn(context, uri)
                actions.run("Attached $name") {
                    try {
                        attachFile(id, file.absolutePath, name)
                    } finally {
                        Attachments.discard(file)
                    }
                }
            }
        }

    val photo =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri != null) {
                val (file, name) = Attachments.copyIn(context, uri)
                actions.run("Attached $name") {
                    try {
                        attachFile(id, file.absolutePath, name)
                    } finally {
                        Attachments.discard(file)
                    }
                }
            }
        }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 96.dp)) {
        // The title, with the check to complete it.
        Row(Modifier.padding(start = 4.dp, end = 16.dp, top = 8.dp), verticalAlignment = Alignment.Top) {
            Box(
                Modifier.size(48.dp).clickable { actions.run(if (row.stage.closed) "Reopened" else "Completed") { setDone(id, !row.stage.closed) } },
                contentAlignment = Alignment.Center,
            ) { CheckMark(row.stage.closed, c.check(row.priority), 26.dp) }
            Text(
                row.title,
                style = MaterialTheme.typography.headlineSmall,
                color = if (row.stage.closed) c.ink2 else c.ink,
                textDecoration = if (row.stage.closed) TextDecoration.LineThrough else null,
                modifier = Modifier.weight(1f).padding(top = 8.dp).clickable { picker = Picker.Title },
            )
        }
        task.parent?.let { parent ->
            Row(Modifier.padding(start = 52.dp, top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Subtask of ${parent.title}",
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.accentText,
                    modifier = Modifier.weight(1f, fill = false).clickable { actions.openTask(parent.id) },
                )
                TextButton(onClick = { actions.run("Made a task of its own") { setParent(id, null) } }) {
                    Text("Make it a task of its own", style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        // Fields as chips: each opens its picker.
        FlowRow(
            Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val (sg, si) = c.stage(row.stage)
            FieldChip(row.statusName.ifEmpty { "Status" }, sg, si) { picker = Picker.Status }
            FieldChip(
                priorityName(row.priority),
                if (row.priority == Priority.URGENT || row.priority == Priority.HIGH) c.highSoft else c.fill,
                if (row.priority == Priority.URGENT) c.danger else if (row.priority == Priority.HIGH) c.highInk else c.ink2,
            ) { picker = Picker.Priority }
            FieldChip(
                row.dueDate?.let { "Due ${friendlyDate(it)}" } ?: "No due date",
                if (row.overdue) c.danger.copy(alpha = 0.12f) else c.fill,
                if (row.overdue) c.danger else c.ink2,
            ) { picker = Picker.Due }
            FieldChip(project?.name ?: "No project", c.fill, c.ink2, dot = project?.let { c.project(it.color) }) { picker = Picker.Project }
            FieldChip(task.epicName ?: "No epic", c.fill, c.ink2) { picker = Picker.Epic }
            FieldChip(task.estimateMin?.let { duration(it) } ?: "No estimate", c.fill, c.ink2) { picker = Picker.Estimate }
            FieldChip(
                if (task.tags.isEmpty()) "No tags" else task.tags.joinToString(" ") { "#${it.name}" },
                c.fill,
                c.ink2,
            ) { picker = Picker.Tags }
            if (row.team && nav.team != null) {
                FieldChip(row.assignee?.let { "@$it" } ?: "Unassigned", c.fill, c.ink2) { picker = Picker.Assignee }
            }
        }

        // Due date in one tap, as on the iPhone.
        Row(Modifier.padding(horizontal = 16.dp).padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val today = Session.today()
            for ((label, date) in listOf("Today" to today, "Tomorrow" to today.plusDays(1), "Next week" to today.plusDays(7))) {
                val iso = date.toString()
                androidx.compose.material3.SuggestionChip(
                    onClick = { if (row.dueDate != iso) edit("Due ${friendlyDate(iso)}", TaskEdit.DueDate(iso)) },
                    label = { Text(label) },
                )
            }
        }

        // Picked for today.
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Do today", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Switch(checked = row.today, onCheckedChange = { on -> edit(if (on) "Picked for today" else "Taken off today", TaskEdit.Today(on)) })
        }

        // A diamond on the desktop's roadmap, on its due date (ADR 056).
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Milestone", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Switch(
                checked = row.milestone,
                onCheckedChange = { on -> edit(if (on) "Made it a milestone" else "No longer a milestone", TaskEdit.Milestone(on)) },
            )
        }

        // Description.
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionLabel("Description", modifier = Modifier.weight(1f))
            IconButton(onClick = { picker = Picker.Description }) { Icon(Icons.Default.Edit, "Edit the description", tint = c.ink2) }
        }
        if (task.description.isBlank()) {
            Text(
                "Add a description",
                color = c.ink3,
                modifier = Modifier.padding(horizontal = 16.dp).clickable { picker = Picker.Description },
            )
        } else {
            Markdown(task.description, Modifier.padding(horizontal = 16.dp))
        }

        // Subtasks.
        SectionLabel("Subtasks", if (task.subtasks.isEmpty()) null else "${task.subtasks.count { it.stage.closed }}/${task.subtasks.size}")
        for (sub in task.subtasks) {
            SwipeTaskRow(sub, showProject = false)
            HorizontalDivider(Modifier.padding(start = 52.dp), color = c.line)
        }
        AddSubtask(task)

        if (task.blockedBy.isNotEmpty()) {
            SectionLabel("Waiting on", color = c.highInk)
            for (other in task.blockedBy) {
                Row(
                    Modifier.fillMaxWidth().clickable { actions.openTask(other.id) }.padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CheckMark(other.stage.closed, c.ink3, 18.dp)
                    Text(other.title, modifier = Modifier.weight(1f))
                    Icon(Icons.AutoMirrored.Filled.ArrowForward, null, tint = c.ink3)
                }
            }
        }

        // Time blocks.
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionLabel("Planned", modifier = Modifier.weight(1f))
            IconButton(onClick = { picker = Picker.Plan }) { Icon(Icons.Default.Schedule, "Plan time for it", tint = c.ink2) }
        }
        if (task.blocks.isEmpty()) {
            Text("Not planned", color = c.ink3, modifier = Modifier.padding(horizontal = 16.dp))
        }
        for (block in task.blocks) {
            BlockRow(block)
        }

        // Notes written about it.
        TaskNotes(id)

        // Files.
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionLabel("Files", modifier = Modifier.weight(1f))
            IconButton(onClick = { photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) {
                Icon(Icons.Default.Photo, "Add a photo", tint = c.ink2)
            }
            IconButton(onClick = { attach.launch(arrayOf("*/*")) }) { Icon(Icons.Default.AttachFile, "Attach a file", tint = c.ink2) }
        }
        if (task.attachments.isEmpty()) {
            Text("No files", color = c.ink3, modifier = Modifier.padding(horizontal = 16.dp))
        }
        for (file in task.attachments) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable {
                        scope.launch { Attachments.open(context, actions.session, file.id)?.let(actions::say) }
                    }.padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Icon(Icons.Default.AttachFile, null, tint = c.ink2)
                Column(Modifier.weight(1f)) {
                    Text(file.name, maxLines = 1)
                    Text(
                        "${size(file.size)}${if (file.onDevice) "" else " · on the server"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = c.ink2,
                    )
                }
                IconButton(onClick = { actions.run("Removed ${file.name}") { removeAttachment(file.id) } }) {
                    Icon(Icons.Default.Close, "Remove ${file.name}", tint = c.ink3)
                }
            }
        }

        Activity(id)

        Text(
            buildString {
                append("Created ${dateTime(task.createdAt)}")
                if (task.byAgent) append(" by an agent")
                append(" · edited ${ago(task.updatedAt)}")
                task.completedAt?.let { append(" · done ${dateTime(it)}") }
            },
            style = MaterialTheme.typography.bodySmall,
            color = c.ink3,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
        )
        TextButton(onClick = { picker = Picker.Delete }, modifier = Modifier.padding(horizontal = 8.dp)) {
            Icon(Icons.Default.Delete, null, tint = c.danger)
            Spacer(Modifier.size(8.dp))
            Text("Delete task", color = c.danger)
        }
    }

    when (picker) {
        Picker.Title ->
            TextDialog("Title", row.title, "Title", onDismiss = { picker = null }) {
                picker = null
                if (it.isNotBlank() && it != row.title) edit("Renamed", TaskEdit.Title(it.trim()))
            }
        Picker.Description ->
            TextDialog("Description", task.description, "Markdown", singleLine = false, onDismiss = { picker = null }) {
                picker = null
                if (it != task.description) edit("Description changed", TaskEdit.Description(it))
            }
        Picker.Status ->
            PickerDialog("Status", statuses.map { Choice(it.id, it.name) }, task.statusId, { picker = null }) {
                picker = null
                edit("Status changed", TaskEdit.Status(it))
            }
        Picker.Priority ->
            PickerDialog("Priority", Priority.entries.map { Choice(it, priorityName(it)) }, row.priority, { picker = null }) {
                picker = null
                edit("Priority changed", TaskEdit.Priority(it))
            }
        Picker.Due ->
            DateDialog(row.dueDate, { picker = null }) {
                picker = null
                edit(if (it == null) "Due date cleared" else "Due ${friendlyDate(it)}", TaskEdit.DueDate(it))
            }
        Picker.Project ->
            PickerDialog(
                "Project",
                listOf(Choice<String?>(null, "No project")) + projects.map { Choice<String?>(it.id, "  ".repeat(it.depth.toInt()) + it.name) },
                task.projectId,
                { picker = null },
            ) {
                picker = null
                edit("Project changed", TaskEdit.Project(it))
            }
        Picker.Epic ->
            PickerDialog(
                "Epic",
                listOf(Choice<String?>(null, "No epic")) + epics.map { Choice<String?>(it.id, it.name) },
                task.epicId,
                { picker = null },
            ) {
                picker = null
                edit("Epic changed", TaskEdit.Epic(it))
            }
        Picker.Estimate ->
            PickerDialog(
                "Estimate",
                listOf(Choice<Long?>(null, "None")) + listOf(15L, 30L, 45L, 60L, 90L, 120L, 180L, 240L).map { Choice<Long?>(it, duration(it)) },
                task.estimateMin,
                { picker = null },
            ) {
                picker = null
                edit("Estimate changed", TaskEdit.Estimate(it))
            }
        Picker.Tags ->
            MultiPickerDialog(
                "Tags",
                tags.map { Choice(it.id, "#${it.name}") },
                task.tags.map { it.id }.toSet(),
                newLabel = "New tag",
                onDismiss = { picker = null },
                onCreate = { name -> actions.run { createTag(name, id) } },
            ) { picked ->
                picker = null
                actions.run("Tags changed") { setTags(id, picked.toList()) }
            }
        Picker.Assignee -> {
            val members = nav.team?.members.orEmpty()
            PickerDialog(
                "Assignee",
                listOf(Choice<String?>(null, "Unassigned")) + members.map { Choice<String?>(it.id, if (it.me) "${it.name} (me)" else it.name) },
                task.assigneeId,
                { picker = null },
            ) {
                picker = null
                edit("Assignee changed", TaskEdit.Assignee(it))
            }
        }
        Picker.Plan -> PlanDialog(id, task.estimateMin?.toInt() ?: 60) { picker = null }
        Picker.Delete ->
            AlertDialog(
                onDismissRequest = { picker = null },
                title = { Text("Delete this task?") },
                text = { Text("Its subtasks go with it. You can undo it right after.") },
                confirmButton = {
                    TextButton(onClick = {
                        picker = null
                        actions.run("Deleted") { deleteTask(id) }
                        onDeleted()
                    }) { Text("Delete", color = c.danger) }
                },
                dismissButton = { TextButton(onClick = { picker = null }) { Text("Cancel") } },
            )
        null -> Unit
    }
}

@Composable
private fun FieldChip(
    text: String,
    ground: Color,
    ink: Color,
    dot: Color? = null,
    onClick: () -> Unit,
) {
    Row(
        Modifier.background(ground, RoundedCornerShape(16.dp)).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (dot != null) Box(Modifier.size(8.dp).background(dot, CircleShape))
        Text(text, color = ink, style = MaterialTheme.typography.labelLarge, maxLines = 1)
    }
}

@Composable
private fun AddSubtask(task: TaskDetail) {
    val actions = LocalActions.current
    var text by remember { mutableStateOf("") }
    val add = {
        val title = text.trim()
        if (title.isNotEmpty()) {
            text = ""
            actions.run("Subtask added") {
                addTask(
                    NewTaskInput(
                        title = title,
                        description = "",
                        parentId = task.row.id,
                        projectId = task.projectId,
                        epicId = task.epicId,
                        statusId = null,
                        priority = null,
                        dueDate = null,
                        today = false,
                        tagIds = emptyList(),
                    ),
                    Session.day(),
                )
            }
        }
    }
    OutlinedTextField(
        text,
        { text = it },
        placeholder = { Text("Add a subtask") },
        leadingIcon = { Icon(Icons.Default.Add, null) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { add() }),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    )
}

/** What changed on the task, newest first (the last 20 changes). */
@Composable
private fun Activity(id: String) {
    var open by remember { mutableStateOf(false) }
    val c = Theme.colors
    Row(Modifier.fillMaxWidth().clickable { open = !open }, verticalAlignment = Alignment.CenterVertically) {
        SectionLabel("History", if (open) null else "Show", modifier = Modifier.weight(1f))
    }
    if (!open) return
    val items by rememberRead(id) { activity(id, 20u) }
    val list = items?.getOrNull() ?: return
    for (item in list) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
            Text("${item.kind.replaceFirstChar { it.uppercase() }} · ${ago(item.at)}", style = MaterialTheme.typography.labelMedium, color = c.ink2)
            for (f in item.fields) {
                Text(
                    "${f.field}: ${f.before.ifEmpty { "—" }} → ${f.after.ifEmpty { "—" }}",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.ink,
                    maxLines = 3,
                )
            }
        }
    }
    Spacer(Modifier.height(8.dp))
}

/** Plans a block for the task: a start time today or another day, and how long. */
@Composable
fun PlanDialog(
    taskId: String,
    initialMinutes: Int = 60,
    onDismiss: () -> Unit,
) {
    val actions = LocalActions.current
    var day by remember { mutableStateOf(Session.today()) }
    var askDay by remember { mutableStateOf(false) }
    var askTime by remember { mutableStateOf(false) }
    val now = java.time.LocalTime.now()
    var start by remember { mutableStateOf(((now.hour * 60 + now.minute) / 30 + 1) * 30 % (24 * 60)) }
    var minutes by remember { mutableStateOf(initialMinutes) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Plan time") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { askDay = true }) { Text("Day: ${friendlyDate(day.toString())}") }
                TextButton(onClick = { askTime = true }) { Text("Start: ${"%02d:%02d".format(start / 60, start % 60)}") }
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    for (m in listOf(30, 60, 90, 120)) {
                        val on = minutes == m
                        Text(
                            duration(m.toLong()),
                            color = if (on) Theme.colors.accentText else Theme.colors.ink2,
                            fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                            modifier =
                                Modifier
                                    .background(if (on) Theme.colors.accentSoft else Theme.colors.fill, RoundedCornerShape(12.dp))
                                    .clickable { minutes = m }
                                    .padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val startAt = day.atStartOfDay(ZoneId.systemDefault()).plusMinutes(start.toLong()).toInstant().toEpochMilli()
                actions.run("Planned") { schedule(taskId, startAt, startAt + minutes * 60_000L) }
                onDismiss()
            }) { Text("Plan") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
    if (askDay) {
        DateDialog(day.toString(), { askDay = false }) {
            askDay = false
            if (it != null) day = LocalDate.parse(it)
        }
    }
    if (askTime) {
        TimeDialog("Start", start, { askTime = false }) {
            askTime = false
            start = it
        }
    }
}

fun priorityName(p: Priority): String =
    when (p) {
        Priority.URGENT -> "Urgent"
        Priority.HIGH -> "High"
        Priority.NORMAL -> "Normal"
        Priority.LOW -> "Low"
    }

fun size(bytes: Long): String =
    when {
        bytes < 1024 -> "$bytes B"
        bytes < 1024 * 1024 -> "${bytes / 1024} KB"
        else -> "%.1f MB".format(bytes / 1024.0 / 1024.0)
    }

/** The notes attached to a task, and "New note" to write one on it. */
@Composable
private fun TaskNotes(taskId: String) {
    val actions = LocalActions.current
    val c = Theme.colors
    val notes by rememberRead(taskId) { taskNotes(taskId) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        SectionLabel("Notes", modifier = Modifier.weight(1f))
        IconButton(onClick = {
            actions.quietThen({ createNote(NewNoteInput(title = "", body = "", folderId = null, taskId = taskId)) }) {
                actions.openNote(it, true)
            }
        }) { Icon(Icons.AutoMirrored.Filled.NoteAdd, "New note", tint = c.ink2) }
    }
    val list = notes?.getOrNull().orEmpty()
    if (list.isEmpty()) Text("No notes", color = c.ink3, modifier = Modifier.padding(horizontal = 16.dp))
    for (note in list) {
        Column(Modifier.fillMaxWidth().clickable { actions.openNote(note.id, false) }.padding(horizontal = 16.dp, vertical = 10.dp)) {
            Text(note.title.ifBlank { "Untitled" }, maxLines = 1)
            if (note.snippet.isNotBlank()) Text(note.snippet, style = MaterialTheme.typography.bodySmall, color = c.ink2, maxLines = 1)
        }
    }
}
