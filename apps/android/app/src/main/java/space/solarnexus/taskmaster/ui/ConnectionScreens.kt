package space.solarnexus.taskmaster.ui

import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.SignInFlow
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.Core
import uniffi.taskmaster_mobile.InviteOffer
import uniffi.taskmaster_mobile.JoinMode
import uniffi.taskmaster_mobile.SyncSpace
import uniffi.taskmaster_mobile.SyncStatus
import uniffi.taskmaster_mobile.SyncStep
import uniffi.taskmaster_mobile.TeamMembership
import uniffi.taskmaster_mobile.TeamRole
import uniffi.taskmaster_mobile.UpdateNeeded
import java.text.DateFormat
import java.util.Date

/**
 * One of the phone's two connections (ADR 055) as its page works on it: the step that runs,
 * and what went wrong with the last one.
 */
private class Connection(
    val session: Session,
    val space: SyncSpace,
    private val scope: CoroutineScope,
) {
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    /** Runs a step off the main thread, then [then] with its answer. */
    fun <T> ask(
        step: suspend () -> T,
        then: (T) -> Unit,
    ) {
        scope.launch {
            busy = true
            error = null
            runCatching { step() }.onSuccess(then).onFailure { error = describe(it) }
            busy = false
        }
    }

    /** Runs a core call that ends with this connection's new status. */
    fun run(step: Core.() -> SyncStatus) = ask({ session.io(step) }) { session.took(space, it) }

    fun connect(address: String) = run { syncConnect(space, address.trim()) }

    fun disconnect() = run { syncDisconnect(space) }
}

@Composable
private fun rememberConnection(space: SyncSpace): Connection {
    val session = LocalActions.current.session
    val scope = rememberCoroutineScope()
    val connection = remember(session, space) { Connection(session, space, scope) }
    // After a restart it is not known what the server asks for: asked while the page shows.
    LaunchedEffect(connection) {
        runCatching { session.io { syncRefresh(space) } }.onSuccess { session.took(space, it) }
    }
    return connection
}

/** A page of [connection]: a progress line while the server is asked, and what it came to. */
@Composable
private fun ConnectionPage(
    connection: Connection,
    status: SyncStatus,
    content: @Composable () -> Unit,
) {
    val c = Theme.colors
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 48.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (connection.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        // Above the steps: what went wrong must not be below the fold.
        when (status.update) {
            UpdateNeeded.APP ->
                Text("${status.url} runs a newer version: update this app to sync. It keeps working offline.", color = c.high)
            UpdateNeeded.SERVER ->
                Text("This app is newer than ${status.url}: that server needs an update to sync again.", color = c.high)
            null -> Unit
        }
        status.notice?.let { Text(it, color = c.high, style = MaterialTheme.typography.bodyMedium) }
        (connection.error ?: status.lastError)?.let {
            Text(it, color = c.danger, style = MaterialTheme.typography.bodyMedium)
        }
        content()
    }
}

/**
 * Settings → Sync: where one's own tasks sync, step by step. The team is a row here, since the
 * sync button stands for both.
 */
@Composable
fun SyncScreen(openTeam: () -> Unit) {
    val own = rememberConnection(SyncSpace.PERSONAL)
    val team = rememberConnection(SyncSpace.TEAM)
    val status by own.session.ownSync.collectAsState()
    val teamStatus by own.session.teamSync.collectAsState()
    ConnectionPage(own, status) {
        when (status.step) {
            SyncStep.ADDRESS -> {
                Address(own, "The address of your task-master server. Your tasks stay on this phone and sync in the background.")
                if (teamStatus.joined) {
                    OutlinedButton(onClick = { own.connect(teamStatus.url) }, enabled = !own.busy) {
                        Text("Use your team's server")
                    }
                    Hint(
                        "Your own tasks sync with no server: they are only on this phone. Your team's server can keep " +
                            "them, in a space the team does not see, but whoever runs it can read them.",
                    )
                }
            }
            SyncStep.ASKING -> Server(own, status)
            SyncStep.TOKEN -> {
                Server(own, status)
                Token(
                    own,
                    if (status.serverTeam == null) {
                        "Make one on the server: task-master-server token add <name>"
                    } else {
                        "Whoever runs the server makes one for you."
                    },
                )
            }
            SyncStep.SIGN_IN -> {
                Server(own, status)
                SignIn(own)
            }
            SyncStep.START -> {
                Server(own, status)
                Start(own, status)
            }
            SyncStep.SYNCING, SyncStep.NOT_ON_TEAM -> {
                Server(own, status)
                if (status.url == teamStatus.url) {
                    Hint(
                        "This is your team's server: whoever runs it can read your tasks. To move them to a server of " +
                            "your own, disconnect here, connect to yours and merge, on each of your devices. You stay on the team.",
                    )
                }
                State(own, status)
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Theme.colors.line)
        ConnectionRow("Team", teamStatus.summary(team = true), openTeam, inset = 0)
        val name = status.teamName
        if (status.joined && !teamStatus.configured && name != null) {
            // This server runs a team this person is on, which the phone does not show yet.
            OutlinedButton(onClick = { team.connect(status.url) }, enabled = !team.busy) { Text("Open $name here") }
            team.error?.let { Text(it, color = Theme.colors.danger) }
        }
        Hint("The team's projects sync apart from your own tasks, with the team's server.")
    }
}

/**
 * Settings → Team (ADR 048, ADR 055): joining a team, the connection its projects sync over,
 * and leaving it. One's own tasks are not concerned. People, roles and invites are managed on
 * the desktop.
 */
@Composable
fun TeamScreen() {
    val team = rememberConnection(SyncSpace.TEAM)
    val status by team.session.teamSync.collectAsState()
    val own by team.session.ownSync.collectAsState()
    val version by team.session.dataVersion.collectAsState()
    val me by produceState<TeamMembership?>(null, version, status, own) {
        value = runCatching { team.session.io { teamMembership() } }.getOrNull()
    }
    ConnectionPage(team, status) {
        me?.let {
            Field("Team", it.team)
            Field("You are", it.member)
            Field("Role", it.role.label())
            Hint("${it.role.hint()} People, roles and invites are managed on the desktop, in Settings → Team.")
        }
        when (status.step) {
            SyncStep.ADDRESS -> Join(team)
            SyncStep.ASKING -> Server(team, status)
            SyncStep.TOKEN -> {
                Token(
                    team,
                    "Whoever runs the server makes one for you. With an invite link you need none: use another server, " +
                        "then paste the link.",
                )
                Server(team, status)
            }
            SyncStep.SIGN_IN -> {
                SignIn(team)
                Server(team, status)
            }
            SyncStep.NOT_ON_TEAM -> {
                val name = status.serverTeam?.let { ", $it" }.orEmpty()
                Text("This phone is connected to ${status.url}, but you are not on its team$name: you left it or were removed.")
                OutlinedButton(onClick = { team.disconnect() }, enabled = !team.busy) { Text("Disconnect from it") }
                Hint("To join again, disconnect, then paste a new invite link.")
            }
            SyncStep.START, SyncStep.SYNCING -> {
                State(team, status)
                Server(team, status)
                Hint(
                    "Disconnecting stops this phone only: you stay on the team. The team's projects go from this phone, " +
                        "your own tasks stay.",
                )
            }
        }
        me?.let { Leave(team, it) }
    }
}

/** Not on a team: by the link someone on it sent, or by its server's address. */
@Composable
private fun Join(team: Connection) {
    var link by rememberSaveable { mutableStateOf("") }
    var offer by remember { mutableStateOf<InviteOffer?>(null) }
    val shown = offer
    if (shown != null) {
        Offer(team, shown, link, cancel = { offer = null })
        return
    }
    OutlinedTextField(
        link,
        { link = it },
        label = { Text("Invite link") },
        placeholder = { Text("https://tasks.example.org/join/#tmi_…") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        modifier = Modifier.fillMaxWidth(),
    )
    Button(
        onClick = { team.ask({ team.session.io { previewInvite(link) } }) { offer = it } },
        enabled = link.isNotBlank() && !team.busy,
    ) { Text("Continue") }
    Hint(
        "Share projects and notes with the people you work with. Someone on the team sends you a link: paste it here. " +
            "Your own tasks are not part of it.",
    )
    HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Theme.colors.line)
    Address(
        team,
        "Or connect to the team's server. You also need a token, or an account to sign in with, from whoever runs it.",
    )
}

@Composable
private fun Offer(
    team: Connection,
    offer: InviteOffer,
    link: String,
    cancel: () -> Unit,
) {
    var device by rememberSaveable { mutableStateOf(offer.deviceName) }
    Text(offer.sentence(), style = MaterialTheme.typography.bodyLarge)
    Field("Role", offer.role.label())
    Field("Server", offer.server)
    OutlinedTextField(
        device,
        { device = it },
        label = { Text("This phone") },
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = { team.run { joinTeam(link, device) } }, enabled = !team.busy) { Text("Join") }
        TextButton(onClick = cancel, enabled = !team.busy) { Text("Cancel") }
    }
    val until = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(offer.expiresAt))
    Hint(
        "${offer.role.hint()} The link works until $until. Your own tasks stay as they are: none of them go to the team " +
            "or its server.",
    )
}

@Composable
private fun Leave(
    team: Connection,
    me: TeamMembership,
) {
    var asking by remember { mutableStateOf(false) }
    HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Theme.colors.line)
    if (me.onlyAdmin) {
        Hint("You are the team's only admin: to leave, make someone else an admin first, on the desktop.")
        return
    }
    TextButton(onClick = { asking = true }, enabled = !team.busy) { Text("Leave the team", color = Theme.colors.danger) }
    Hint("Leaving takes you off the team on all your devices.")
    if (!asking) return
    AlertDialog(
        onDismissRequest = { asking = false },
        title = { Text("Leave ${me.team}?") },
        text = {
            Text(
                if (me.ownTasksThere) {
                    "Your own tasks sync with this server too, and will no longer. They stay on this phone; you can " +
                        "connect to a server of your own in Settings → Sync."
                } else {
                    "You leave it on all your devices, and coming back needs a new invite. Your own tasks stay on this phone."
                },
            )
        },
        confirmButton = {
            TextButton(onClick = {
                asking = false
                team.run { leaveTeam() }
            }) { Text("Leave the team", color = Theme.colors.danger) }
        },
        dismissButton = { TextButton(onClick = { asking = false }) { Text("Stay") } },
    )
}

// What both pages show of their connection.

@Composable
private fun Address(
    connection: Connection,
    hint: String,
) {
    var address by rememberSaveable { mutableStateOf("") }
    OutlinedTextField(
        address,
        { address = it },
        label = { Text("Server address") },
        placeholder = { Text("tasks.example.org") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        modifier = Modifier.fillMaxWidth(),
    )
    Button(onClick = { connection.connect(address) }, enabled = address.isNotBlank() && !connection.busy) { Text("Connect") }
    Hint(hint)
}

@Composable
private fun Token(
    connection: Connection,
    hint: String,
) {
    val token = rememberTextFieldState()
    OutlinedSecureTextField(token, label = { Text("Token") }, modifier = Modifier.fillMaxWidth())
    val typed = token.text.toString().trim()
    Button(
        onClick = { connection.run { syncSetToken(connection.space, typed) } },
        enabled = typed.isNotEmpty() && !connection.busy,
    ) { Text("Save token") }
    Hint(hint)
}

@Composable
private fun SignIn(connection: Connection) {
    val context = LocalContext.current
    Button(
        onClick = {
            connection.ask({ SignInFlow.begin(connection.session, connection.space) }) { page ->
                CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(page))
            }
        },
        enabled = !connection.busy,
    ) { Text("Sign in") }
    Hint("This server signs in with an identity provider. Its page opens in the browser and comes back here.")
}

/** Signed in: how this phone's own tasks and the server's come together. */
@Composable
private fun Start(
    own: Connection,
    status: SyncStatus,
) {
    status.teamName?.let {
        Hint(
            "This is the server of $it. Your own tasks go in a space there that the team does not see, but whoever runs " +
                "the server can read them.",
        )
    }
    Button(onClick = { own.run { syncJoin(JoinMode.MERGE) } }, enabled = !own.busy) {
        Text("Merge with this phone's tasks")
    }
    OutlinedButton(onClick = { own.run { syncJoin(JoinMode.REPLACE) } }, enabled = !own.busy) {
        Text("Replace this phone's tasks", color = Theme.colors.danger)
    }
    Hint(
        if (status.serverEmpty == true) {
            "The server has none of your tasks yet: this phone's will be uploaded."
        } else {
            "Merge keeps both. Replace backs up this phone's tasks, then takes the server's."
        },
    )
}

/** The server, this phone's name there, and the way to let go of it. */
@Composable
private fun Server(
    connection: Connection,
    status: SyncStatus,
) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Server", style = MaterialTheme.typography.labelMedium, color = Theme.colors.ink2)
            Text(status.url, style = MaterialTheme.typography.bodyLarge)
            if (status.joined) Hint("This phone: ${status.deviceName}")
        }
        TextButton(onClick = { connection.disconnect() }, enabled = !connection.busy) {
            Text(if (status.joined) "Disconnect" else "Use another", color = Theme.colors.danger)
        }
    }
}

/** How the last round went. */
@Composable
private fun State(
    connection: Connection,
    status: SyncStatus,
) {
    Field("State", status.stateText())
    Field("Waiting to upload", "${status.pending}")
    status.lastSyncAt?.let { Field("Last sync", ago(it)) }
    if (status.clockWarning) Hint("This phone's clock is more than a minute off.")
    Button(onClick = { connection.run { syncNow(connection.space) } }, enabled = !connection.busy) { Text("Sync now") }
}

/** A settings page as a row, with its state. */
@Composable
fun ConnectionRow(
    title: String,
    summary: String,
    open: () -> Unit,
    inset: Int = 16,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = open).padding(horizontal = inset.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(summary, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Theme.colors.ink3)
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
internal fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2)
}

private fun SyncStatus.stateText(): String =
    when {
        syncing -> "Syncing"
        lastError != null -> "Last round failed"
        lastSyncAt == null -> "Starting"
        else -> "Up to date"
    }

/** For the row that opens the page: the team by name, or the server, and how it is doing. */
internal fun SyncStatus.summary(team: Boolean = false): String =
    when (step) {
        SyncStep.ADDRESS -> "Not set up"
        SyncStep.ASKING, SyncStep.START -> "$url · not started"
        SyncStep.TOKEN, SyncStep.SIGN_IN -> "$url · sign in"
        SyncStep.SYNCING -> "${teamName?.takeIf { team } ?: url} · ${stateText().lowercase()}"
        SyncStep.NOT_ON_TEAM -> "$url · not on the team"
    }

internal fun InviteOffer.sentence(): String =
    when {
        forDevice -> "Adds this phone to $name's devices in the team $team."
        invitedBy != null -> "$invitedBy invites you to $team as $name."
        else -> "You are invited to $team as $name."
    }

private fun TeamRole.label(): String =
    when (this) {
        TeamRole.ADMIN -> "Admin"
        TeamRole.MEMBER -> "Member"
        TeamRole.VIEWER -> "Viewer"
    }

private fun TeamRole.hint(): String =
    when (this) {
        TeamRole.ADMIN -> "Admins edit everything, invite people and change roles."
        TeamRole.MEMBER -> "Members edit everything of the team."
        TeamRole.VIEWER -> "Viewers read everything and comment."
    }
