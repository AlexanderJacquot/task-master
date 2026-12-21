package space.solarnexus.taskmaster.ui

import android.net.Uri
import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Notes
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Link
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.SignInFlow
import space.solarnexus.taskmaster.Updater
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.NewNoteInput
import uniffi.taskmaster_mobile.Scope

/** The tabs of the bottom bar. */
private enum class Tab(val route: String, val title: String, val icon: ImageVector) {
    Today("today", "Today", Icons.Default.WbSunny),
    Inbox("inbox", "Inbox", Icons.Default.Inbox),
    Plan("plan", "Plan", Icons.Default.CalendarMonth),
    Browse("browse", "Browse", Icons.Default.FolderOpen),
    Notes("notes", "Notes", Icons.AutoMirrored.Filled.Notes),
}

private fun encode(s: String) = Uri.encode(s)

/** The app: five tabs, a top bar with search and settings, and the + button to capture. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun App(
    session: Session,
    links: MutableStateFlow<Link?>,
) {
    val nav = rememberNavController()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val actions =
        remember(session) {
            AppActions(session, snackbar, scope, openTask = { id -> nav.navigate("task/$id") })
        }
    var capture by remember { mutableStateOf<String?>(null) }
    var search by rememberSaveable { mutableStateOf<String?>(null) }
    val entry by nav.currentBackStackEntryAsState()
    val route = entry?.destination?.route
    val tab = Tab.entries.firstOrNull { it.route == route }
    val status by session.syncStatus.collectAsState()

    // Reminders need the permission on Android 13 and later; asked once, at the first start.
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        // A release build looks for a newer version once per start.
        if (Updater.enabled && Updater.check() is Updater.State.Available) {
            val result = snackbar.showSnackbar("An update is available", actionLabel = "Settings")
            if (result == SnackbarResult.ActionPerformed) nav.navigate("settings")
        }
    }

    // Links from notifications, the share sheet and the sign-in.
    val link by links.collectAsState()
    LaunchedEffect(link) {
        when (val l = link ?: return@LaunchedEffect) {
            is Link.Task -> nav.navigate("task/${l.id}")
            is Link.Capture -> capture = l.text
            is Link.SignedIn -> {
                nav.navigate("settings") { launchSingleTop = true }
                runCatching { SignInFlow.finish(session, l.url) }
                    .onSuccess { snackbar.showSnackbar("Signed in") }
                    .onFailure { snackbar.showSnackbar(describe(it)) }
            }
        }
        links.value = null
    }

    androidx.compose.runtime.CompositionLocalProvider(LocalActions provides actions) {
        Scaffold(
            snackbarHost = { SnackbarHost(snackbar) },
            topBar = {
                TopAppBar(
                    title = {
                        if (search != null && (tab != null)) {
                            TextField(
                                search!!,
                                { search = it },
                                placeholder = { Text(if (tab == Tab.Notes) "Search notes" else "Search tasks") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                colors =
                                    TextFieldDefaults.colors(
                                        focusedContainerColor = Color.Transparent,
                                        unfocusedContainerColor = Color.Transparent,
                                    ),
                            )
                        } else {
                            Text(titleFor(route, entry?.arguments?.getString("title")))
                        }
                    },
                    navigationIcon = {
                        if (tab == null) {
                            IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                        }
                    },
                    actions = {
                        if (tab != null) {
                            if (search == null) {
                                IconButton(onClick = { search = "" }) { Icon(Icons.Default.Search, "Search") }
                            } else {
                                IconButton(onClick = { search = null }) { Icon(Icons.Default.Close, "Close search") }
                            }
                        }
                        IconButton(onClick = { actions.run { if (!undo()) throw IllegalStateException("Nothing to undo") } }) {
                            Icon(Icons.AutoMirrored.Filled.Undo, "Undo")
                        }
                        if (route != "settings") {
                            IconButton(onClick = { nav.navigate("settings") }) {
                                when {
                                    status.syncing -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                                    status.configured && status.lastError != null -> Icon(Icons.Default.CloudOff, "Sync failed: settings")
                                    status.joined -> Icon(Icons.Default.CloudSync, "Sync and settings")
                                    else -> Icon(Icons.Default.Settings, "Settings")
                                }
                            }
                        }
                    },
                )
            },
            bottomBar = {
                if (tab != null) {
                    NavigationBar {
                        for (t in Tab.entries) {
                            NavigationBarItem(
                                selected = t == tab,
                                onClick = {
                                    search = null
                                    nav.navigate(t.route) {
                                        popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                                        launchSingleTop = true
                                        restoreState = true
                                    }
                                },
                                icon = { if (t == Tab.Inbox) InboxIcon(t.icon) else Icon(t.icon, null) },
                                label = { Text(t.title) },
                            )
                        }
                    }
                }
            },
            floatingActionButton = {
                if (tab != null && search == null) {
                    FloatingActionButton(onClick = {
                        if (tab == Tab.Notes) {
                            scope.launch {
                                runCatching {
                                    session.io { createNote(NewNoteInput(title = "", body = "", folderId = null, taskId = null)) }
                                }.onSuccess { nav.navigate("note/$it") }.onFailure { snackbar.showSnackbar(describe(it)) }
                            }
                        } else {
                            capture = ""
                        }
                    }) { Icon(Icons.Default.Add, if (tab == Tab.Notes) "New note" else "Add a task") }
                }
            },
        ) { padding ->
            Box(Modifier.padding(padding)) {
                Routes(nav, search)
            }
        }
        capture?.let { initial ->
            CaptureSheet(initial, forToday = tab == Tab.Today, onDismiss = { capture = null })
        }
    }
}

/** The Inbox tab's icon, with how many captures wait there. */
@Composable
private fun InboxIcon(icon: ImageVector) {
    val counts by rememberRead { navigation(Session.day()).counts }
    val inbox = counts?.getOrNull()?.inbox ?: 0u
    if (inbox > 0u) {
        BadgedBox(badge = { Badge { Text("$inbox") } }) { Icon(icon, null) }
    } else {
        Icon(icon, null)
    }
}

private fun titleFor(
    route: String?,
    title: String?,
): String =
    when {
        route == null -> ""
        route.startsWith("scope/") -> title ?: "Tasks"
        route.startsWith("task/") -> "Task"
        route.startsWith("note/") -> "Note"
        route == "settings" -> "Settings"
        else -> Tab.entries.firstOrNull { it.route == route }?.title ?: ""
    }

@Composable
private fun Routes(
    nav: NavHostController,
    search: String?,
) {
    val open = { scope: Scope, title: String, board: Boolean ->
        nav.navigate("scope/${encode(scope.route())}?title=${encode(title)}&board=$board")
    }
    NavHost(nav, startDestination = Tab.Today.route) {
        composable(Tab.Today.route) {
            if (search != null) SearchResults(search) else TodayScreen(openPlan = { nav.navigate(Tab.Plan.route) })
        }
        composable(Tab.Inbox.route) { if (search != null) SearchResults(search) else InboxScreen() }
        composable(Tab.Plan.route) { if (search != null) SearchResults(search) else PlanScreen() }
        composable(Tab.Browse.route) { if (search != null) SearchResults(search) else BrowseScreen(open) }
        composable(Tab.Notes.route) { NotesScreen(search.orEmpty(), openNote = { nav.navigate("note/$it") }) }
        composable(
            "scope/{scope}?title={title}&board={board}",
            arguments =
                listOf(
                    navArgument("scope") { type = NavType.StringType },
                    navArgument("title") {
                        type = NavType.StringType
                        nullable = true
                    },
                    navArgument("board") {
                        type = NavType.BoolType
                        defaultValue = false
                    },
                ),
        ) { e ->
            ScopeScreen(scopeOf(e.arguments?.getString("scope").orEmpty()), e.arguments?.getBoolean("board") ?: false)
        }
        composable("task/{id}") { e ->
            TaskDetailScreen(e.arguments?.getString("id").orEmpty(), onDeleted = { nav.popBackStack() })
        }
        composable("note/{id}") { e ->
            NoteScreen(e.arguments?.getString("id").orEmpty(), onDeleted = { nav.popBackStack() })
        }
        composable("settings") { SettingsScreen() }
    }
}
