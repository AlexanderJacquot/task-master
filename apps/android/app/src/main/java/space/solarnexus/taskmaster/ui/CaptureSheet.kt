package space.solarnexus.taskmaster.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import space.solarnexus.taskmaster.Attachments
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.CapturePlace

/**
 * Quick capture: one line read by the desktop's parser as it is typed (`Call Ana ^friday
 * !high #calls @Clients`), with what it understood shown below. As on the iPhone: it starts
 * in the project it was opened from ([place]); pick another project and an epic, today, a
 * photo, and "More fields" to add it and open its page.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun CaptureSheet(
    initial: String,
    place: CapturePlace,
    onDismiss: () -> Unit,
) {
    val actions = LocalActions.current
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val sheet = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf(initial) }
    var today by remember { mutableStateOf(place.today) }
    var projectId by remember { mutableStateOf(place.projectId) }
    var epicId by remember { mutableStateOf(place.epicId) }
    var photo by remember { mutableStateOf<Uri?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var pickProject by remember { mutableStateOf(false) }
    var pickEpic by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val preview by rememberRead(text) { previewCapture(text, Session.day()) }
    val nav by rememberRead { navigation(Session.day()) }
    // The personal projects, and the team project it was opened from.
    val projects = nav?.getOrNull()?.projects.orEmpty().filter { !it.team || it.id == place.projectId }
    val looseEpics = nav?.getOrNull()?.looseEpics.orEmpty()
    val picked = projects.firstOrNull { it.id == projectId }
    // A task lives in one space: a team project (or loose epic) offers the team's epics.
    val team = picked?.team ?: looseEpics.firstOrNull { it.id == epicId }?.team ?: false
    val epics =
        (picked?.epics ?: projects.filter { it.team == team }.flatMap { it.epics }) + looseEpics.filter { it.team == team }
    val pickedEpic = epics.firstOrNull { it.id == epicId }
    val c = Theme.colors
    val p = preview?.getOrNull()
    // The line's own @Project or epic wins over the pick.
    val lineNames = p?.project != null || p?.epic != null
    val photos =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) photo = uri }

    fun add(open: Boolean) {
        val line = text
        val shot = photo
        scope.launch {
            val result =
                runCatching {
                    val id = actions.session.io { captureTo(line, Session.day(), today, projectId, epicId) }
                    if (shot != null) {
                        val (file, name) = withContext(Dispatchers.IO) { Attachments.copyIn(context, shot) }
                        try {
                            actions.session.io { attachFile(id, file.absolutePath, name) }
                        } finally {
                            Attachments.discard(file)
                        }
                    }
                    id
                }
            result.onSuccess { id ->
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                text = ""
                photo = null
                error = null
                sheet.hide()
                onDismiss()
                if (open) actions.openTask(id) else actions.say("Added")
            }.onFailure { error = describe(it) }
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp).imePadding()) {
            OutlinedTextField(
                text,
                { text = it },
                placeholder = { Text("What needs doing?") },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (text.isNotBlank()) add(false) }),
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
            )
            if (p != null && text.isNotBlank()) {
                FlowRow(
                    Modifier.padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    p.project?.let {
                        if (it.known) Chip(it.name, c.fill, c.done) else Chip("No project '${it.name}'", c.fill, c.danger)
                    }
                    p.epic?.let {
                        if (it.known) Chip(it.name, c.fill, c.done) else Chip("No epic '${it.name}'", c.fill, c.danger)
                    }
                    p.tags.forEach { Chip("#${it.name}" + if (it.known) "" else " (new)", c.fill, c.ink2) }
                    p.priority?.let { Chip(priorityName(it), c.highSoft, c.highInk) }
                    p.dueDate?.let { Chip("Due ${friendlyDate(it)}", c.fill, c.ink2) }
                }
                p.warnings.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = c.high) }
            } else {
                Text(
                    "#tag  @Project  !priority  ^date",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.ink3,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
            error?.let { Text(it, color = c.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp)) }
            FlowRow(
                Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                FilterChip(
                    selected = picked != null,
                    onClick = { pickProject = true },
                    label = {
                        Text(
                            picked?.name ?: "Inbox",
                            textDecoration = if (lineNames && picked != null) TextDecoration.LineThrough else null,
                        )
                    },
                    leadingIcon = { Icon(Icons.Default.FolderOpen, null, Modifier.size(18.dp)) },
                )
                FilterChip(
                    selected = pickedEpic != null,
                    onClick = { pickEpic = true },
                    label = {
                        Text(
                            pickedEpic?.name ?: "No epic",
                            textDecoration = if (lineNames && pickedEpic != null) TextDecoration.LineThrough else null,
                        )
                    },
                    enabled = epics.isNotEmpty(),
                    leadingIcon = { Icon(Icons.Default.Flag, null, Modifier.size(18.dp)) },
                )
                FilterChip(
                    selected = today,
                    onClick = { today = !today },
                    label = { Text("Today") },
                    leadingIcon = { Icon(Icons.Default.WbSunny, null, Modifier.size(18.dp)) },
                )
                FilterChip(
                    selected = photo != null,
                    onClick = {
                        if (photo != null) {
                            photo = null
                        } else {
                            photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        }
                    },
                    label = { Text(if (photo != null) "Photo ✓" else "Photo") },
                    leadingIcon = { Icon(Icons.Default.PhotoCamera, null, Modifier.size(18.dp)) },
                )
            }
            Row(
                Modifier.fillMaxWidth().padding(top = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.End,
            ) {
                TextButton(onClick = { add(true) }, enabled = text.isNotBlank()) { Text("More fields") }
                Button(onClick = { add(false) }, enabled = text.isNotBlank(), modifier = Modifier.padding(start = 8.dp)) { Text("Add") }
            }
        }
    }
    if (pickProject) {
        PickerDialog(
            "Project",
            listOf(Choice<String?>(null, "Inbox")) +
                projects.map { Choice<String?>(it.id, "  ".repeat(it.depth.toInt()) + it.name) } +
                Choice<String?>(NEW_PROJECT, "New project…"),
            selected = projectId,
            onDismiss = { pickProject = false },
        ) { id ->
            pickProject = false
            if (id == NEW_PROJECT) {
                onDismiss()
                actions.go("newproject")
            } else {
                // An epic of another project, or of the other space, does not follow.
                val next = projects.firstOrNull { it.id == id }
                val home = projects.firstOrNull { pr -> pr.epics.any { it.id == epicId } }
                val elsewhere = home != null && home.id != id
                val otherSpace = next != null && pickedEpic != null && pickedEpic.team != next.team
                if (elsewhere || otherSpace) epicId = null
                projectId = id
            }
        }
    }
    if (pickEpic) {
        PickerDialog(
            "Epic",
            listOf(Choice<String?>(null, "No epic")) + epics.map { Choice<String?>(it.id, it.name) },
            selected = epicId,
            onDismiss = { pickEpic = false },
        ) { id ->
            pickEpic = false
            epicId = id
            // Picking an epic of a project also picks the project.
            projects.firstOrNull { pr -> pr.epics.any { it.id == id } }?.let { projectId = it.id }
        }
    }
}

private const val NEW_PROJECT = "\u0000new"
