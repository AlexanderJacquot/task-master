package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.describe

/**
 * Quick capture: one line read by the desktop's parser as it is typed (`Call Ana ^friday
 * !high #calls @Clients`), with what it understood shown below, and a switch to pick it
 * for today.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun CaptureSheet(
    initial: String,
    forToday: Boolean,
    onDismiss: () -> Unit,
) {
    val actions = LocalActions.current
    val sheet = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf(initial) }
    var today by remember { mutableStateOf(forToday) }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    val preview by rememberRead(text) { previewCapture(text, Session.day()) }
    val c = Theme.colors
    fun add() {
        val line = text
        scope.launch {
            val result = runCatching { actions.session.io { captureTo(line, Session.day(), today, null, null) } }
            result.onSuccess {
                text = ""
                error = null
                sheet.hide()
                onDismiss()
                actions.say("Added")
            }.onFailure { error = describe(it) }
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 16.dp).imePadding()) {
            Text("New task", style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(
                text,
                { text = it },
                placeholder = { Text("Buy milk ^tomorrow !high #errand @Home") },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { add() }),
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).focusRequester(focus),
            )
            val p = preview?.getOrNull()
            if (p != null && text.isNotBlank()) {
                FlowRow(
                    Modifier.padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    p.project?.let { Chip(it.name + if (it.known) "" else " (unknown)", c.fill, if (it.known) c.ink2 else c.ink3) }
                    p.epic?.let { Chip(it.name + if (it.known) "" else " (unknown)", c.fill, if (it.known) c.ink2 else c.ink3) }
                    p.dueDate?.let { Chip("Due ${friendlyDate(it)}", c.fill, c.ink2) }
                    p.priority?.let { Chip(priorityName(it), c.highSoft, c.highInk) }
                    p.tags.forEach { Chip("#${it.name}" + if (it.known) "" else " (new)", c.fill, c.ink2) }
                }
                p.warnings.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = c.high) }
            }
            error?.let { Text(it, color = c.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp)) }
            Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Today", modifier = Modifier.padding(end = 8.dp))
                Switch(today, { today = it })
                Text(
                    "^date  !priority  #tag  @project",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.ink3,
                    modifier = Modifier.weight(1f).padding(horizontal = 12.dp),
                )
                Button(onClick = { add() }, enabled = text.isNotBlank()) { Text("Add") }
            }
        }
    }
}
