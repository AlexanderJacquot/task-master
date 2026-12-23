package space.solarnexus.taskmaster.ui

import android.appwidget.AppWidgetManager
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.BuildConfig
import space.solarnexus.taskmaster.DockItem
import space.solarnexus.taskmaster.Prefs
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.Updater
import space.solarnexus.taskmaster.Widgets
import uniffi.taskmaster_mobile.coreVersion

/**
 * The phone's settings: sync and the team (screens of their own), what the placed widgets
 * show, the dock (the bottom bar's buttons), updates of the app, and its versions.
 */
@Composable
fun SettingsScreen(
    openSync: () -> Unit,
    openTeam: () -> Unit,
) {
    val session = LocalActions.current.session
    val own by session.ownSync.collectAsState()
    val team by session.teamSync.collectAsState()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 48.dp)) {
        SectionLabel("Sync and team")
        ConnectionRow("Sync", own.summary(), openSync)
        ConnectionRow("Team", team.summary(team = true), openTeam)
        HorizontalDivider(Modifier.padding(vertical = 16.dp), color = Theme.colors.line)
        WidgetSection()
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

/**
 * What each placed Calendar or Tasks widget shows; a tap opens the same screen as the
 * launcher's own widget settings, which are easy to miss (and often absent before Android 12).
 */
@Composable
private fun WidgetSection() {
    val context = LocalContext.current
    var placed by remember { mutableStateOf(emptyList<Widgets.Placed>()) }
    // Read again on the way back from the setup screen or the home screen.
    LifecycleResumeEffect(Unit) {
        placed = Widgets.placed(context)
        onPauseOrDispose {}
    }
    SectionLabel("Widgets")
    placed.forEach { widget ->
        ConnectionRow(widget.title, widget.shows, {
            context.startActivity(
                Intent(context, widget.setup).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget.id),
            )
        })
    }
    Hint16(
        if (placed.isEmpty()) {
            "Hold the home screen, then Widgets, to add Today, Tasks or Calendar. Choose here what a placed Calendar or Tasks widget shows."
        } else {
            "Tap a widget to change what it shows."
        },
    )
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
