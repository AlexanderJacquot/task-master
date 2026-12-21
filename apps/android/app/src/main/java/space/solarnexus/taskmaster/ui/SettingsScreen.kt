package space.solarnexus.taskmaster.ui

import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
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
import space.solarnexus.taskmaster.SignInFlow
import space.solarnexus.taskmaster.Updater
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.AuthMode
import uniffi.taskmaster_mobile.JoinMode
import uniffi.taskmaster_mobile.SyncStatus
import uniffi.taskmaster_mobile.UpdateNeeded
import uniffi.taskmaster_mobile.coreVersion

/** Sync with a server (step by step), updates of the app, and its versions. */
@Composable
fun SettingsScreen() {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 48.dp)) {
        SyncSection()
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
private fun SyncSection() {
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
