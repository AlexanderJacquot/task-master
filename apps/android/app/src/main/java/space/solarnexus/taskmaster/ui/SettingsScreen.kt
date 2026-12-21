package space.solarnexus.taskmaster.ui

import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.AddCircleOutline
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.RemoveCircleOutline
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.BuildConfig
import space.solarnexus.taskmaster.DockItem
import space.solarnexus.taskmaster.Prefs
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.SignInFlow
import space.solarnexus.taskmaster.Updater
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.AuthMode
import uniffi.taskmaster_mobile.JoinMode
import uniffi.taskmaster_mobile.SyncStatus
import uniffi.taskmaster_mobile.UpdateNeeded
import uniffi.taskmaster_mobile.coreVersion

/**
 * The phone's settings: sync (its own screen), the dock (the bottom bar's buttons), updates
 * of the app, and its versions.
 */
@Composable
fun SettingsScreen(openSync: () -> Unit) {
    val status by LocalActions.current.session.syncStatus.collectAsState()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 48.dp)) {
        SectionLabel("Sync")
        Row(
            Modifier.fillMaxWidth().clickable(onClick = openSync).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(if (status.configured) status.url else "Not set up", style = MaterialTheme.typography.bodyLarge)
                Text(
                    when {
                        !status.joined -> "Sync this phone with your task-master server"
                        status.syncing -> "Syncing"
                        status.lastError != null -> "Last round failed"
                        else -> status.lastSyncAt?.let { "Up to date · ${ago(it)}" } ?: "Up to date"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = Theme.colors.ink2,
                )
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Theme.colors.ink3)
        }
        HorizontalDivider(Modifier.padding(vertical = 16.dp), color = Theme.colors.line)
        DockSection()
        HorizontalDivider(Modifier.padding(vertical = 16.dp), color = Theme.colors.line)
        UpdateSection()
        HorizontalDivider(Modifier.padding(vertical = 16.dp), color = Theme.colors.line)
        SectionLabel("About")
        Text(
            "Task Master ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) · core ${coreVersion()}",
            style = MaterialTheme.typography.bodyMedium,
            color = Theme.colors.ink2,
            modifier = Modifier.padding(horizontal = 16.dp),
        )
    }
}

/** The sync steps on a screen of their own (from the sync button and Settings). */
@Composable
fun SyncScreen() {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 48.dp)) { SyncSection() }
}

/**
 * The dock: the bottom bar's buttons, in order. Up to five; Browse always stays, since
 * everything not in the dock is reached from it. Projects can be pinned.
 */
@Composable
private fun DockSection() {
    val prefs = LocalActions.current.prefs
    val dock by prefs.dock.collectAsState()
    val nav by rememberRead { navigation(Session.day()) }
    val projects = nav?.getOrNull()?.projects.orEmpty()
    val c = Theme.colors
    SectionLabel("Dock", "up to ${Prefs.MAX_ITEMS} · Browse stays")
    dock.forEachIndexed { i, item ->
        DockRow(item.icon(), item.title(nav?.getOrNull())) {
            IconButton(onClick = { prefs.move(i, -1) }, enabled = i > 0) { Icon(Icons.Default.KeyboardArrowUp, "Move up") }
            IconButton(onClick = { prefs.move(i, 1) }, enabled = i < dock.size - 1) {
                Icon(Icons.Default.KeyboardArrowDown, "Move down")
            }
            IconButton(onClick = { prefs.remove(item) }, enabled = item != DockItem.Browse) {
                Icon(Icons.Default.RemoveCircleOutline, "Remove from the dock", tint = if (item != DockItem.Browse) c.danger else c.ink3)
            }
        }
    }
    val screens = DockItem.screens.filter { it !in dock }
    if (screens.isNotEmpty()) {
        SectionLabel("Screens")
        screens.forEach { item ->
            DockRow(item.icon(), item.title(null)) {
                IconButton(onClick = { prefs.add(item) }, enabled = dock.size < Prefs.MAX_ITEMS) {
                    Icon(Icons.Default.AddCircleOutline, "Add to the dock")
                }
            }
        }
    }
    SectionLabel("Projects")
    val pinnable = projects.filter { p -> dock.none { it is DockItem.Project && it.id == p.id } }
    if (projects.isEmpty()) {
        Hint16("No projects yet")
    } else if (pinnable.isEmpty()) {
        Hint16("Every project is in the dock")
    }
    pinnable.forEach { p ->
        DockRow(null, p.name, dot = c.project(p.color), indent = p.depth.toInt()) {
            IconButton(onClick = { prefs.add(DockItem.Project(p.id)) }, enabled = dock.size < Prefs.MAX_ITEMS) {
                Icon(Icons.Default.AddCircleOutline, "Pin to the dock")
            }
        }
    }
    if (dock.size >= Prefs.MAX_ITEMS) Hint16("The dock is full: take a button out to add another.")
    if (!prefs.isStandard) {
        TextButton(onClick = { prefs.reset() }, modifier = Modifier.padding(horizontal = 8.dp)) { Text("Reset the dock") }
    }
}

@Composable
private fun DockRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector?,
    title: String,
    dot: androidx.compose.ui.graphics.Color? = null,
    indent: Int = 0,
    buttons: @Composable () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp + 16.dp * indent, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (icon != null) Icon(icon, null, tint = Theme.colors.ink2)
        if (dot != null) {
            androidx.compose.foundation.layout.Box(
                Modifier.size(10.dp).background(dot, androidx.compose.foundation.shape.CircleShape),
            )
        }
        Text(title, modifier = Modifier.weight(1f), maxLines = 1)
        buttons()
    }
}

@Composable
private fun Hint16(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
}

private enum class Step { Address, Token, SignIn, Join, Syncing }

private fun SyncStatus.step(): Step =
    when {
        !configured -> Step.Address
        joined -> Step.Syncing
        !signedIn && auth == AuthMode.TOKEN -> Step.Token
        !signedIn && auth == AuthMode.OIDC -> Step.SignIn
        else -> Step.Join
    }

@Composable
fun SyncSection() {
    val actions = LocalActions.current
    val session = actions.session
    val context = LocalContext.current
    val status by session.syncStatus.collectAsState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var address by remember { mutableStateOf("") }
    val token = rememberTextFieldState()
    val c = Theme.colors
    fun go(step: suspend () -> SyncStatus) {
        scope.launch {
            busy = true
            error = null
            runCatching { step() }.onSuccess(session::took).onFailure { error = describe(it) }
            busy = false
        }
    }

    SectionLabel("Sync")
    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 16.dp))
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when (status.step()) {
            Step.Address -> {
                OutlinedTextField(
                    address,
                    { address = it },
                    label = { Text("Server address") },
                    placeholder = { Text("tasks.example.org") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(onClick = { go { session.io { syncConnect(address.trim()) } } }, enabled = address.isNotBlank() && !busy) {
                    Text("Connect")
                }
                Hint("The address of your task-master server. Your tasks stay on this phone and sync in the background.")
            }
            Step.Token -> {
                Server(status, busy) { go { session.io { syncDisconnect() } } }
                OutlinedSecureTextField(token, label = { Text("Token") }, modifier = Modifier.fillMaxWidth())
                val typed = token.text.toString().trim()
                Button(onClick = { go { session.io { syncSetToken(typed) } } }, enabled = typed.isNotEmpty() && !busy) {
                    Text("Save token")
                }
                Hint("Make one on the server: task-master-server token add <name>")
            }
            Step.SignIn -> {
                Server(status, busy) { go { session.io { syncDisconnect() } } }
                Button(
                    onClick = {
                        scope.launch {
                            busy = true
                            error = null
                            runCatching {
                                val page = SignInFlow.begin(session)
                                CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(page))
                            }.onFailure { error = describe(it) }
                            busy = false
                        }
                    },
                    enabled = !busy,
                ) { Text("Sign in") }
                Hint("This server signs in with an identity provider. Its page opens in the browser and comes back here.")
            }
            Step.Join -> {
                Server(status, busy) { go { session.io { syncDisconnect() } } }
                Button(onClick = { go { session.io { syncJoin(JoinMode.MERGE) } } }, enabled = !busy) {
                    Text("Merge with this phone's tasks")
                }
                OutlinedButton(onClick = { go { session.io { syncJoin(JoinMode.REPLACE) } } }, enabled = !busy) {
                    Text("Replace this phone's tasks", color = c.danger)
                }
                Hint(
                    if (status.serverEmpty == true) {
                        "The server is empty: this phone's tasks will be uploaded."
                    } else {
                        "Merge keeps both. Replace backs up this phone's tasks, then takes the server's."
                    },
                )
            }
            Step.Syncing -> {
                Server(status, busy) { go { session.io { syncDisconnect() } } }
                Field("State", if (status.syncing) "Syncing" else if (status.lastError == null) "Up to date" else "Last round failed")
                Field("Waiting to upload", "${status.pending}")
                status.teamName?.let { Field("Team", it) }
                status.teamMember?.let { Field("You are", it) }
                status.lastSyncAt?.let { Field("Last sync", ago(it)) }
                if (status.clockWarning) Hint("This phone's clock is more than a minute off.")
                Button(onClick = { go { session.io { syncNow() } } }, enabled = !busy) { Text("Sync now") }
            }
        }
        when (status.update) {
            UpdateNeeded.APP -> Text("The server is newer: update this app to sync. It keeps working offline.", color = c.high)
            UpdateNeeded.SERVER -> Text("This app is newer than the server: update the server to sync.", color = c.high)
            null -> Unit
        }
        (error ?: status.lastError)?.let { Text(it, color = c.danger, style = MaterialTheme.typography.bodyMedium) }
    }
}

@Composable
private fun Server(
    status: SyncStatus,
    busy: Boolean,
    disconnect: () -> Unit,
) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Server", style = MaterialTheme.typography.labelMedium, color = Theme.colors.ink2)
            Text(status.url, style = MaterialTheme.typography.bodyLarge)
        }
        TextButton(onClick = disconnect, enabled = !busy) { Text("Disconnect", color = Theme.colors.danger) }
    }
}

@Composable
private fun Field(
    label: String,
    value: String,
) {
    Row(Modifier.fillMaxWidth()) {
        Text(label, color = Theme.colors.ink2, modifier = Modifier.weight(1f))
        Text(value)
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2)
}

@Composable
private fun UpdateSection() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by Updater.state.collectAsState()
    SectionLabel("Updates")
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!Updater.enabled) {
            Hint("This is a development build: install new ones with adb. Release builds update themselves.")
            return
        }
        when (val s = state) {
            Updater.State.Idle, Updater.State.UpToDate, is Updater.State.Failed -> {
                when (s) {
                    Updater.State.UpToDate -> Hint("This is the latest version.")
                    is Updater.State.Failed -> Text(s.message, color = Theme.colors.danger)
                    else -> Unit
                }
                OutlinedButton(onClick = { scope.launch { Updater.check() } }) { Text("Check for updates") }
            }
            Updater.State.Checking -> LinearProgressIndicator(Modifier.fillMaxWidth())
            is Updater.State.Available -> {
                Text("Version ${s.release.version} is available.")
                s.release.notes?.let { Hint(it) }
                if (Updater.canInstall(context)) {
                    Button(onClick = { scope.launch { Updater.install(context, s.release) } }) { Text("Download and install") }
                } else {
                    Hint("Android asks you once to let Task Master install its updates.")
                    Button(onClick = {
                        context.startActivity(Updater.allowInstallsIntent(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }) { Text("Allow updates") }
                }
            }
            is Updater.State.Downloading -> {
                Text("Downloading ${s.release.version}…")
                LinearProgressIndicator(progress = { s.fraction }, modifier = Modifier.fillMaxWidth())
            }
            Updater.State.Installing -> Hint("Confirm the update in Android's installer.")
        }
    }
}
