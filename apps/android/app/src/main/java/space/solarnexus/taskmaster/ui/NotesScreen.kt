package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import uniffi.taskmaster_mobile.NoteDetail
import uniffi.taskmaster_mobile.NoteEdit
import uniffi.taskmaster_mobile.NoteItem
import uniffi.taskmaster_mobile.NoteLinkKind

/** The notes, folder by folder, or those matching a search. */
@Composable
fun NotesScreen(
    query: String,
    openNote: (String) -> Unit,
) {
    if (query.isNotBlank()) {
        val found by rememberRead(query) { searchNotes(query) }
        Loaded(found) { notes ->
            if (notes.isEmpty()) Message("No notes match") else NoteList(notes, null, openNote)
        }
        return
    }
    val overview by rememberRead { notes() }
    Loaded(overview) { o ->
        if (o.notes.isEmpty()) {
            Message("No notes yet", "Notes written on the desktop show up here. Add one with the + button.")
            return@Loaded
        }
        val folders = o.folders.associateBy { it.id }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
            val groups = o.notes.groupBy { it.folderId }
            for ((folderId, notes) in groups) {
                val folder = folderId?.let { folders[it] }
                item("f:$folderId") { SectionLabel(folder?.name ?: "Not in a folder", "${notes.size}") }
                items(notes, key = { it.id }) { note -> NoteRow(note, openNote) }
            }
        }
    }
}

@Composable
private fun NoteList(
    notes: List<NoteItem>,
    @Suppress("SameParameterValue") header: String?,
    openNote: (String) -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        if (header != null) item("h") { SectionLabel(header) }
        items(notes, key = { it.id }) { NoteRow(it, openNote) }
    }
}

@Composable
private fun NoteRow(
    note: NoteItem,
    openNote: (String) -> Unit,
) {
    val c = Theme.colors
    Column(Modifier.fillMaxWidth().clickable { openNote(note.id) }.padding(horizontal = 16.dp, vertical = 12.dp)) {
        Text(note.title.ifBlank { "Untitled" }, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = c.ink)
        if (note.snippet.isNotBlank()) {
            Text(note.snippet, style = MaterialTheme.typography.bodyMedium, color = c.ink2, maxLines = 2)
        }
        Text(
            listOfNotNull(note.task?.title?.let { "On $it" }, ago(note.updatedAt), if (note.team) "Team" else null).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            color = c.ink3,
        )
    }
    HorizontalDivider(Modifier.padding(start = 16.dp), color = c.line)
}

/** A note: read as markdown, or edited as text. */
@Composable
fun NoteScreen(
    id: String,
    onDeleted: () -> Unit,
) {
    val note by rememberRead(id) { note(id) }
    Loaded(note) { NoteBody(it, onDeleted) }
}

@Composable
private fun NoteBody(
    note: NoteDetail,
    onDeleted: () -> Unit,
) {
    val actions = LocalActions.current
    val c = Theme.colors
    // A note with nothing in it yet (one just made) opens in the editor.
    var editing by remember(note.id) { mutableStateOf(note.title.isBlank() && note.body.isBlank()) }
    var title by remember(note.id) { mutableStateOf(note.title) }
    var body by remember(note.id) { mutableStateOf(note.body) }
    var deleting by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 96.dp)) {
        if (editing) {
            OutlinedTextField(title, { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(16.dp))
            OutlinedTextField(
                body,
                { body = it },
                label = { Text("Markdown") },
                minLines = 12,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            )
            Row(Modifier.padding(8.dp)) {
                TextButton(onClick = {
                    editing = false
                    title = note.title
                    body = note.body
                }) { Text("Cancel") }
                TextButton(onClick = {
                    editing = false
                    val edits =
                        listOfNotNull(
                            NoteEdit.Title(title).takeIf { title != note.title },
                            NoteEdit.Body(body).takeIf { body != note.body },
                        )
                    if (edits.isNotEmpty()) actions.run("Note saved") { editNote(note.id, edits) }
                }) { Text("Save") }
            }
        } else {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    note.title.ifBlank { "Untitled" },
                    style = MaterialTheme.typography.headlineSmall,
                    color = c.ink,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { editing = true }) { Icon(Icons.Default.Edit, "Edit the note", tint = c.ink2) }
                IconButton(onClick = { deleting = true }) { Icon(Icons.Default.Delete, "Delete the note", tint = c.ink2) }
            }
            Text(
                listOfNotNull(note.folderName, "edited ${ago(note.updatedAt)}").joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = c.ink3,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
            note.task?.let { task ->
                Text(
                    "On ${task.title}",
                    color = c.accentText,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).clickable { actions.openTask(task.id) },
                )
            }
            Markdown(note.body, Modifier.padding(16.dp))
            val tasks = note.links.filter { it.kind == NoteLinkKind.TASK }
            if (tasks.isNotEmpty()) {
                SectionLabel("Linked tasks")
                for (link in tasks) {
                    Text(
                        link.title,
                        color = c.accentText,
                        modifier = Modifier.fillMaxWidth().clickable { actions.openTask(link.id) }.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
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
