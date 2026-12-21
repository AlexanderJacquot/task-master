package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import space.solarnexus.taskmaster.Session
import uniffi.taskmaster_mobile.NewProjectInput

/** The desktop's project palette (apps/desktop/src/features/organize/projectColors.ts). */
val PROJECT_COLORS =
    listOf(
        "#ef4444", "#f97316", "#f59e0b", "#22c55e", "#14b8a6",
        "#3b82f6", "#6366f1", "#a855f7", "#ec4899", "#64748b",
    )

/** A new personal project: its name, a colour, and optionally the project it sits inside. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NewProjectScreen(onCreated: (String, String) -> Unit) {
    val actions = LocalActions.current
    val nav by rememberRead { navigation(Session.day()) }
    var name by remember { mutableStateOf("") }
    var color by remember { mutableStateOf(PROJECT_COLORS[5]) }
    var parentId by remember { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf(false) }
    // Only personal top-level projects can hold another, as on the iPhone.
    val parents = nav?.getOrNull()?.projects.orEmpty().filter { !it.team && it.depth == 0u }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        SectionLabel("Colour", modifier = Modifier.padding(0.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            for (hex in PROJECT_COLORS) {
                val c = parseHex(hex)!!
                Box(
                    Modifier
                        .size(36.dp)
                        .then(if (hex == color) Modifier.border(3.dp, Theme.colors.ink, CircleShape) else Modifier)
                        .padding(4.dp)
                        .background(c, CircleShape)
                        .clickable { color = hex }
                        .semantics { contentDescription = "Colour $hex" + if (hex == color) ", picked" else "" },
                )
            }
        }
        OutlinedButton(onClick = { picking = true }) {
            Text("Inside: " + (parents.firstOrNull { it.id == parentId }?.name ?: "nothing (top level)"))
        }
        Button(
            onClick = {
                val trimmed = name.trim()
                actions.quietThen({ createProject(NewProjectInput(name = trimmed, color = color, parentId = parentId)) }) {
                    onCreated(it, trimmed)
                }
            },
            enabled = name.isNotBlank(),
        ) { Text("Create") }
    }
    if (picking) {
        PickerDialog(
            "Inside",
            listOf(Choice<String?>(null, "Nothing (top level)")) + parents.map { Choice<String?>(it.id, it.name) },
            selected = parentId,
            onDismiss = { picking = false },
        ) {
            parentId = it
            picking = false
        }
    }
}
