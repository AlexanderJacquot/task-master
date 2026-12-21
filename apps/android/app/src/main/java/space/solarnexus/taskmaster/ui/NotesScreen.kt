package space.solarnexus.taskmaster.ui

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.FormatListBulleted
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.FormatBold
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Photo
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Title
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import space.solarnexus.taskmaster.Attachments
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.NewNoteInput
import uniffi.taskmaster_mobile.NoteDetail
import uniffi.taskmaster_mobile.NoteEdit
import uniffi.taskmaster_mobile.NoteFolderItem
import uniffi.taskmaster_mobile.NoteItem
import uniffi.taskmaster_mobile.Scope
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/**
 * The notes, folder by folder (or one folder), searchable. As on the iPhone: new note, new
 * folder, a folder's menu (new note here, rename, delete), and on a note a swipe or long press
 * to delete it or move it to another folder.
 */
@Composable
fun NotesScreen(
    query: String,
    folderId: String?,
) {
    val actions = LocalActions.current
    var search by remember { mutableStateOf(query) }
    var naming by remember { mutableStateOf<NoteFolderItem?>(null) }
    var newFolder by remember { mutableStateOf(false) }
    var deletingFolder by remember { mutableStateOf<NoteFolderItem?>(null) }
    val overview by rememberRead { notes() }
    val found by rememberRead(search) { if (search.isBlank()) null else searchNotes(search) }
    val folders = overview?.getOrNull()?.folders.orEmpty()
    val newNote = { folder: String? ->
        actions.quietThen({ createNote(NewNoteInput(title = "", body = "", folderId = folder, taskId = null)) }) {
            actions.openNote(it, true)
        }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            TextField(
                search,
                { search = it },
                placeholder = { Text("Search notes") },
                leadingIcon = { Icon(Icons.Default.Search, null) },
                singleLine = true,
                colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent),
                modifier = Modifier.weight(1f),
            )
            if (folderId == null) {
                IconButton(onClick = { newFolder = true }) { Icon(Icons.Default.CreateNewFolder, "New folder") }
            }
            IconButton(onClick = { newNote(folderId) }) { Icon(Icons.Default.Add, "New note") }
        }
        if (search.isNotBlank()) {
            Loaded(found) { notes ->
                val list = notes.orEmpty().filter { folderId == null || it.folderId == folderId }
                if (list.isEmpty()) {
                    Message("No notes match")
                } else {
                    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                        items(list, key = { it.id }) { NoteRow(it, folders) }
                    }
                }
            }
            return@Column
        }
        Loaded(overview) { o ->
            val notes = o.notes.filter { folderId == null || it.folderId == folderId }
            if (notes.isEmpty() && (folderId != null || o.folders.isEmpty())) {
                Message("No notes yet", "Add one with the + button.")
                return@Loaded
            }
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                for (folder in o.folders.filter { folderId == null || it.id == folderId }) {
                    val inFolder = notes.filter { it.folderId == folder.id }
                    item("f:${folder.id}") {
                        FolderHeader(
                            folder,
                            inFolder.size,
                            newNote = { newNote(folder.id) },
                            rename = { naming = folder },
                            delete = { deletingFolder = folder },
                        )
                    }
                    items(inFolder, key = { it.id }) { NoteRow(it, o.folders) }
                }
                if (folderId == null) {
                    val loose = notes.filter { it.folderId == null }
                    if (loose.isNotEmpty()) {
                        item("f:none") { SectionLabel("No folder", "${loose.size}") }
                        items(loose, key = { it.id }) { NoteRow(it, o.folders) }
                    }
                }
            }
        }
    }
    if (newFolder) {
        TextDialog("New folder", "", "Name", onDismiss = { newFolder = false }) { name ->
            newFolder = false
            if (name.isNotBlank()) actions.run("Folder made") { createNoteFolder(name.trim()) }
        }
    }
    naming?.let { folder ->
        TextDialog("Rename the folder", folder.name, "Name", onDismiss = { naming = null }) { name ->
            naming = null
            if (name.isNotBlank() && name != folder.name) actions.run("Folder renamed") { renameNoteFolder(folder.id, name.trim()) }
        }
    }
    deletingFolder?.let { folder ->
        AlertDialog(
            onDismissRequest = { deletingFolder = null },
            title = { Text("Delete \"${folder.name}\"?") },
            text = { Text("Its notes stay, without a folder.") },
            confirmButton = {
                TextButton(onClick = {
                    deletingFolder = null
                    actions.run("Folder deleted") { deleteNoteFolder(folder.id) }
                }) { Text("Delete", color = Theme.colors.danger) }
            },
            dismissButton = { TextButton(onClick = { deletingFolder = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun FolderHeader(
    folder: NoteFolderItem,
    count: Int,
    newNote: () -> Unit,
    rename: () -> Unit,
    delete: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { SectionLabel(folder.name, "$count") }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreHoriz, "Folder menu", tint = Theme.colors.ink2) }
            DropdownMenu(menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("New note here") }, onClick = {
                    menu = false
                    newNote()
                })
                DropdownMenuItem(text = { Text("Rename") }, onClick = {
                    menu = false
                    rename()
                })
                DropdownMenuItem(text = { Text("Delete folder", color = Theme.colors.danger) }, onClick = {
                    menu = false
                    delete()
                })
            }
        }
    }
}

/** "Edited Today 21:40", "Edited Yesterday", or the date. */
private fun edited(ms: Long): String {
    val at = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault())
    val days = Session.today().toEpochDay() - at.toLocalDate().toEpochDay()
    return when (days) {
        0L -> "Today ${clock(ms)}"
        1L -> "Yesterday"
        else -> at.toLocalDate().format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    }
}

/** A note in a list: swipe left to delete, long press to move it or delete it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun NoteRow(
    note: NoteItem,
    folders: List<NoteFolderItem>,
) {
    val actions = LocalActions.current
    val c = Theme.colors
    var menu by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf(false) }
    val state = rememberSwipeToDismissBoxState()
    LaunchedEffect(state.currentValue) {
        if (state.currentValue == SwipeToDismissBoxValue.EndToStart) {
            actions.run("Note deleted") { deleteNote(note.id) }
            state.snapTo(SwipeToDismissBoxValue.Settled)
        }
    }
    Box {
        SwipeToDismissBox(
            state = state,
            enableDismissFromStartToEnd = false,
            backgroundContent = {
                Row(
                    Modifier.fillMaxSize().background(c.danger).padding(horizontal = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.End,
                ) {
                    Icon(Icons.Default.Delete, null, tint = Color.White)
                    Text("Delete", color = Color.White, modifier = Modifier.padding(start = 8.dp))
                }
            },
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(c.ground)
                    .combinedClickable(onClick = { actions.openNote(note.id, false) }, onLongClick = { menu = true })
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                Text(note.title.ifBlank { "Untitled" }, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = c.ink)
                if (note.snippet.isNotBlank()) {
                    Text(note.snippet, style = MaterialTheme.typography.bodyMedium, color = c.ink2, maxLines = 2)
                }
                Text(
                    listOfNotNull("Edited ${edited(note.updatedAt)}", note.task?.title?.let { "On $it" }, if (note.team) "Team" else null)
                        .joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.ink3,
                )
            }
        }
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(text = { Text("Move to…") }, onClick = {
                menu = false
                moving = true
            })
            DropdownMenuItem(text = { Text("Delete", color = c.danger) }, onClick = {
                menu = false
                actions.run("Note deleted") { deleteNote(note.id) }
            })
        }
    }
    HorizontalDivider(Modifier.padding(start = 16.dp), color = c.line)
    if (moving) {
        PickerDialog(
            "Move to",
            listOf(Choice<String?>(null, "No folder")) + folders.map { Choice<String?>(it.id, it.name) },
            selected = note.folderId,
            onDismiss = { moving = false },
        ) { id ->
            moving = false
            actions.run("Moved") { editNote(note.id, listOf(NoteEdit.Folder(id))) }
        }
    }
}

/**
 * A note: read as markdown (checklists tick, task and project links open, embedded files
 * open), or edited with autosave. [startEditing] is set for a note just made: it opens in the
 * editor, and is thrown away if it is left empty.
 */
@Composable
fun NoteScreen(
    id: String,
    startEditing: Boolean,
    onDeleted: () -> Unit,
) {
    val note by rememberRead(id) { note(id) }
    when {
        note?.exceptionOrNull() is uniffi.taskmaster_mobile.AppException.NotFound -> Message("This note was deleted")
        else -> Loaded(note) { NoteBody(it, startEditing, onDeleted) }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun NoteBody(
    note: NoteDetail,
    startEditing: Boolean,
    onDeleted: () -> Unit,
) {
    val actions = LocalActions.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val c = Theme.colors
    var editing by remember(note.id) { mutableStateOf(startEditing || (note.title.isBlank() && note.body.isBlank())) }
    var deleting by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var taskMenu by remember { mutableStateOf(false) }
    var folderMenu by remember { mutableStateOf(false) }
    var attaching by remember { mutableStateOf(false) }
    val notes by rememberRead { notes() }
    val folders = notes?.getOrNull()?.folders.orEmpty()
    val links = note.links.associateBy { it.url }
    val openLink = { url: String ->
        when {
            url.startsWith("task:") -> actions.openTask(url.removePrefix("task:"))
            url.startsWith("project:") -> {
                val pid = url.removePrefix("project:")
                actions.go(scopeRoute(Scope.Project(pid), links[url]?.title ?: "Project"))
            }
            url.startsWith("attachment:") ->
                scope.launch { Attachments.open(context, actions.session, url.removePrefix("attachment:"))?.let(actions::say) }
        }
        Unit
    }

    if (editing) {
        NoteEditor(note, startEditing, done = { editing = false })
    } else {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 96.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    note.title.ifBlank { "Untitled" },
                    style = MaterialTheme.typography.headlineSmall,
                    color = c.ink,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { editing = true }) { Icon(Icons.Default.Edit, "Edit the note", tint = c.ink2) }
                Box {
                    IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "Note menu", tint = c.ink2) }
                    DropdownMenu(menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(
                            text = { Text(if (note.task == null) "Attach to a task" else "Attach to another task") },
                            onClick = {
                                menu = false
                                attaching = true
                            },
                        )
                        if (note.task != null) {
                            DropdownMenuItem(text = { Text("Detach from the task") }, onClick = {
                                menu = false
                                actions.run("Detached") { editNote(note.id, listOf(NoteEdit.Task(null))) }
                            })
                        }
                        DropdownMenuItem(text = { Text("Share") }, onClick = {
                            menu = false
                            val text = listOf("# ${note.title.ifBlank { "Untitled" }}", note.body).joinToString("\n\n")
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                            context.startActivity(Intent.createChooser(send, note.title.ifBlank { "Note" }))
                        })
                        DropdownMenuItem(text = { Text("Delete", color = c.danger) }, onClick = {
                            menu = false
                            deleting = true
                        })
                    }
                }
            }
            FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box {
                    AssistChip(
                        onClick = { folderMenu = true },
                        label = { Text(note.folderName ?: "No folder") },
                        leadingIcon = { Icon(Icons.Default.Folder, null) },
                    )
                    DropdownMenu(folderMenu, onDismissRequest = { folderMenu = false }) {
                        (listOf<NoteFolderItem?>(null) + folders).forEach { f ->
                            DropdownMenuItem(text = { Text(f?.name ?: "No folder") }, onClick = {
                                folderMenu = false
                                if (f?.id != note.folderId) actions.run("Moved") { editNote(note.id, listOf(NoteEdit.Folder(f?.id))) }
                            })
                        }
                    }
                }
                val task = note.task
                if (task != null) {
                    Box {
                        Text(
                            (if (task.stage.closed) "✓ " else "○ ") + task.title,
                            color = c.accentText,
                            style = MaterialTheme.typography.labelLarge,
                            modifier =
                                Modifier
                                    .padding(top = 8.dp)
                                    .background(c.accentSoft, RoundedCornerShape(8.dp))
                                    .combinedClickable(onClick = { actions.openTask(task.id) }, onLongClick = { taskMenu = true })
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                        DropdownMenu(taskMenu, onDismissRequest = { taskMenu = false }) {
                            DropdownMenuItem(text = { Text("Open the task") }, onClick = {
                                taskMenu = false
                                actions.openTask(task.id)
                            })
                            DropdownMenuItem(text = { Text("Attach to another task") }, onClick = {
                                taskMenu = false
                                attaching = true
                            })
                            DropdownMenuItem(text = { Text("Detach") }, onClick = {
                                taskMenu = false
                                actions.run("Detached") { editNote(note.id, listOf(NoteEdit.Task(null))) }
                            })
                        }
                    }
                } else {
                    AssistChip(onClick = { attaching = true }, label = { Text("Attach to a task") }, leadingIcon = { Icon(Icons.Default.Link, null) })
                }
            }
            if (note.body.isBlank()) {
                Text(
                    "Tap to write",
                    color = c.ink3,
                    modifier = Modifier.fillMaxWidth().clickable { editing = true }.padding(16.dp),
                )
            } else {
                Markdown(
                    note.body,
                    Modifier.padding(16.dp),
                    links = links,
                    onLink = openLink,
                    onToggle = { line, checked ->
                        actions.quiet { editNote(note.id, listOf(NoteEdit.Body(toggleCheckbox(note.body, line, checked)))) }
                    },
                )
            }
            Text(
                listOfNotNull(
                    note.attachments.size.takeIf { it > 0 }?.let { "$it ${if (it == 1) "file" else "files"}" },
                    "Edited ${edited(note.updatedAt)}",
                ).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = c.ink3,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }
    }
    if (attaching) {
        TaskPicker(onDismiss = { attaching = false }) { taskId ->
            attaching = false
            actions.run("Attached") { editNote(note.id, listOf(NoteEdit.Task(taskId))) }
        }
    }
    if (deleting) {
        AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text("Delete this note?") },
            text = { Text("You can undo it right after.") },
            confirmButton = {
                TextButton(onClick = {
                    deleting = false
                    actions.run("Note deleted") { deleteNote(note.id) }
                    onDeleted()
                }) { Text("Delete", color = c.danger) }
            },
            dismissButton = { TextButton(onClick = { deleting = false }) { Text("Cancel") } },
        )
    }
}

/**
 * The note's editor: title and markdown, saved 0.7 s after typing stops, when leaving and when
 * the app goes to the background. A bar formats the line (heading, bold, list, checklist), adds
 * a photo, and `[[` lists tasks to link. A new note left empty is thrown away.
 */
@Composable
private fun NoteEditor(
    note: NoteDetail,
    isNew: Boolean,
    done: () -> Unit,
) {
    val actions = LocalActions.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val c = Theme.colors
    var title by remember(note.id) { mutableStateOf(note.title) }
    var body by remember(note.id) { mutableStateOf(TextFieldValue(note.body)) }
    var saved by remember(note.id) { mutableStateOf(note.title to note.body) }
    val current by rememberUpdatedState(title to body.text)

    fun save() {
        val (t, b) = current
        if (t to b == saved) return
        val edits =
            listOfNotNull(NoteEdit.Title(t).takeIf { t != saved.first }, NoteEdit.Body(b).takeIf { b != saved.second })
        saved = t to b
        actions.quiet { editNote(note.id, edits) }
    }

    LaunchedEffect(title, body.text) {
        delay(700)
        save()
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(note.id) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) save() }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            val (t, b) = current
            if (isNew && t.isBlank() && b.isBlank()) {
                actions.quiet { deleteNote(note.id) }
            } else {
                save()
            }
        }
    }

    val photos =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri != null) {
                scope.launch {
                    runCatching {
                        val (file, name) = withContext(Dispatchers.IO) { Attachments.copyIn(context, uri) }
                        try {
                            name to actions.session.io { attachNoteFile(note.id, file.absolutePath, name) }
                        } finally {
                            Attachments.discard(file)
                        }
                    }.onSuccess { (name, id) -> body = insertLine(body, "![$name](attachment:$id)") }
                        .onFailure { actions.say(space.solarnexus.taskmaster.describe(it)) }
                }
            }
        }

    // `[[` and what follows it, up to the cursor: a task to link.
    val before = body.text.substring(0, body.selection.start.coerceIn(0, body.text.length))
    val linking = Regex("""\[\[([^\]\n]*)$""").find(before)

    Column(Modifier.fillMaxSize().imePadding()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            TextField(
                title,
                { title = it },
                placeholder = { Text("Title") },
                singleLine = true,
                textStyle = MaterialTheme.typography.headlineSmall,
                colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent),
                modifier = Modifier.fillMaxWidth(),
            )
            TextField(
                body,
                { body = it },
                placeholder = { Text("Write in markdown") },
                colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent),
                keyboardOptions = KeyboardOptions.Default,
                modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp),
            )
        }
        if (linking != null) {
            TaskLinkSuggestions(linking.groupValues[1]) { task ->
                val start = linking.range.first
                val end = before.length
                val link = "[${task.title}](task:${task.id})"
                val text = body.text.substring(0, start) + link + body.text.substring(end)
                body = TextFieldValue(text, TextRange(start + link.length))
            }
        }
        HorizontalDivider(color = c.line)
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { body = prefixLine(body, "## ") }) { Icon(Icons.Default.Title, "Heading") }
            IconButton(onClick = { body = wrap(body, "**") }) { Icon(Icons.Default.FormatBold, "Bold") }
            IconButton(onClick = { body = prefixLine(body, "- ") }) { Icon(Icons.AutoMirrored.Filled.FormatListBulleted, "List") }
            IconButton(onClick = { body = prefixLine(body, "- [ ] ") }) { Icon(Icons.Default.CheckBox, "Checklist") }
            IconButton(onClick = { body = insert(body, "[[") }) { Icon(Icons.Default.Link, "Link a task") }
            IconButton(onClick = { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) {
                Icon(Icons.Default.Photo, "Add a photo")
            }
            TextButton(onClick = {
                save()
                done()
            }) {
                Icon(Icons.Default.Done, null)
                Text("Done", modifier = Modifier.padding(start = 4.dp))
            }
        }
    }
}

/** The five best tasks for what follows `[[`. */
@Composable
private fun TaskLinkSuggestions(
    query: String,
    pick: (uniffi.taskmaster_mobile.TaskRow) -> Unit,
) {
    val c = Theme.colors
    val found by rememberRead(query) { if (query.isBlank()) emptyList() else search(query, Session.day()).take(5) }
    Column(Modifier.fillMaxWidth().background(c.raised).padding(vertical = 4.dp)) {
        val tasks = found?.getOrNull().orEmpty()
        if (tasks.isEmpty()) {
            Text(
                if (query.isBlank()) "Type to find a task to link" else "No task matches",
                color = c.ink3,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }
        for (task in tasks) {
            Text(
                task.title,
                maxLines = 1,
                modifier = Modifier.fillMaxWidth().clickable { pick(task) }.padding(horizontal = 16.dp, vertical = 10.dp),
            )
        }
    }
}

/** Puts [prefix] at the start of the cursor's line. */
private fun prefixLine(
    v: TextFieldValue,
    prefix: String,
): TextFieldValue {
    val at = v.selection.start.coerceIn(0, v.text.length)
    val start = v.text.lastIndexOf('\n', at - 1) + 1
    val text = v.text.substring(0, start) + prefix + v.text.substring(start)
    return TextFieldValue(text, TextRange(at + prefix.length))
}

/** Wraps the selection in [mark] (or puts a pair at the cursor). */
private fun wrap(
    v: TextFieldValue,
    mark: String,
): TextFieldValue {
    val s = v.selection.min.coerceIn(0, v.text.length)
    val e = v.selection.max.coerceIn(0, v.text.length)
    val text = v.text.substring(0, s) + mark + v.text.substring(s, e) + mark + v.text.substring(e)
    return TextFieldValue(text, if (s == e) TextRange(s + mark.length) else TextRange(e + 2 * mark.length))
}

private fun insert(
    v: TextFieldValue,
    what: String,
): TextFieldValue {
    val at = v.selection.start.coerceIn(0, v.text.length)
    return TextFieldValue(v.text.substring(0, at) + what + v.text.substring(at), TextRange(at + what.length))
}

/** Adds [line] on a line of its own after the cursor's line. */
private fun insertLine(
    v: TextFieldValue,
    line: String,
): TextFieldValue {
    val at = v.selection.start.coerceIn(0, v.text.length)
    val end = v.text.indexOf('\n', at).let { if (it < 0) v.text.length else it }
    val lead = if (end == 0) "" else "\n"
    val text = v.text.substring(0, end) + lead + line + "\n" + v.text.substring(end).removePrefix("\n")
    return TextFieldValue(text, TextRange(end + lead.length + line.length + 1))
}

/** Picks a task by searching (with the same sort and filter as search), to attach a note to. */
@Composable
fun TaskPicker(
    onDismiss: () -> Unit,
    onPick: (String) -> Unit,
) {
    val prefs = LocalActions.current.prefs
    val order by prefs.searchOrder.collectAsState()
    val hideClosed by prefs.hideClosed.collectAsState()
    var query by remember { mutableStateOf("") }
    val found by rememberRead(query, order, hideClosed) {
        if (query.isBlank()) emptyList() else arrange(search(query, Session.day()), order, hideClosed)
    }
    Dialog(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().background(Theme.colors.ground, RoundedCornerShape(20.dp)).padding(vertical = 12.dp)) {
            Text("Attach to a task", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 16.dp))
            OutlinedTextField(
                query,
                { query = it },
                placeholder = { Text("Search tasks") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            )
            SearchOptions(order, hideClosed)
            LazyColumn(Modifier.heightIn(max = 360.dp)) {
                items(found?.getOrNull().orEmpty(), key = { it.id }) { task ->
                    Text(
                        (if (task.stage.closed) "✓ " else "") + task.title,
                        modifier = Modifier.fillMaxWidth().clickable { onPick(task.id) }.padding(horizontal = 16.dp, vertical = 12.dp),
                    )
                }
            }
            TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.End).padding(end = 8.dp)) { Text("Cancel") }
        }
    }
}
