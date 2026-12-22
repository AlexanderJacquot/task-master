package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Attachments
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.Shared
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.NewTaskInput

/**
 * "Add to Inbox" for what another app shared, as the iPhone's share extension: the title
 * to edit, the link and the text (the task's description) and how many images (its
 * files). The text is not read as capture syntax: a shared `#` or `@` stays as it is.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareSheet(
    shared: Shared,
    onDismiss: () -> Unit,
) {
    val actions = LocalActions.current
    val haptic = LocalHapticFeedback.current
    val sheet = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf(shared.title) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val c = Theme.colors

    fun close() {
        shared.images.forEach(Attachments::discard)
        onDismiss()
    }

    fun add() {
        busy = true
        scope.launch {
            runCatching {
                actions.session.io {
                    val id =
                        addTask(
                            NewTaskInput(
                                title = title.trim(),
                                description = shared.description,
                                parentId = null,
                                projectId = null,
                                epicId = null,
                                statusId = null,
                                priority = null,
                                dueDate = null,
                                today = false,
                                tagIds = emptyList(),
                            ),
                            Session.day(),
                        )
                    for (image in shared.images) attachFile(id, image.absolutePath, image.name)
                }
            }.onSuccess {
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                sheet.hide()
                close()
                actions.say("Added to the Inbox")
            }.onFailure {
                busy = false
                error = describe(it)
            }
        }
    }

    ModalBottomSheet(onDismissRequest = ::close, sheetState = sheet) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp).imePadding(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Add to Inbox", style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(title, { title = it }, label = { Text("Title") }, modifier = Modifier.fillMaxWidth())
            shared.link?.let { link ->
                Labelled("Link", link)
            }
            if (shared.text.isNotEmpty() && shared.text != shared.link) Labelled("Text", shared.text)
            if (shared.images.isNotEmpty()) {
                Labelled("Attachments", if (shared.images.size == 1) "1 image" else "${shared.images.size} images")
            }
            error?.let { Text(it, color = c.danger, style = MaterialTheme.typography.bodySmall) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = ::close) { Text("Cancel") }
                Button(onClick = ::add, enabled = !busy && title.isNotBlank()) { Text("Add") }
            }
        }
    }
}

@Composable
private fun Labelled(
    label: String,
    value: String,
) {
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium, color = Theme.colors.ink3)
        Text(value, style = MaterialTheme.typography.bodyMedium, maxLines = 6, overflow = TextOverflow.Ellipsis)
    }
}
