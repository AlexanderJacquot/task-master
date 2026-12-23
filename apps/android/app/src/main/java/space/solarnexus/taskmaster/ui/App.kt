package space.solarnexus.taskmaster.ui

import android.Manifest
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Notes
import androidx.compose.material.icons.automirrored.filled.Redo
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SyncProblem
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.CompositionLocalProvider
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
import androidx.navigation.NavBackStackEntry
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
import space.solarnexus.taskmaster.DockItem
import space.solarnexus.taskmaster.Link
import space.solarnexus.taskmaster.Prefs
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.Shared
import space.solarnexus.taskmaster.SignInFlow
import space.solarnexus.taskmaster.Updater
import space.solarnexus.taskmaster.describe
import uniffi.taskmaster_mobile.CaptureOrigin
import uniffi.taskmaster_mobile.CapturePlace
import uniffi.taskmaster_mobile.Navigation
import uniffi.taskmaster_mobile.NewNoteInput
import uniffi.taskmaster_mobile.Scope
import uniffi.taskmaster_mobile.SyncHealth
import uniffi.taskmaster_mobile.SyncSpace
import uniffi.taskmaster_mobile.syncHealth

private fun encode(s: String) = Uri.encode(s)

/** The route a dock item opens. */
fun DockItem.route(): String =
    when (this) {
        is DockItem.Project -> "dock/project/$id"
        else -> key
    }

/** The route of a scope's list (or board). */
fun scopeRoute(
    scope: Scope,
    title: String,
    board: Boolean = false,
): String = "scope/${encode(scope.route())}?title=${encode(title)}&board=$board"

fun DockItem.icon(): ImageVector =
    when (this) {
        DockItem.Today -> Icons.Default.WbSunny
        DockItem.Inbox -> Icons.Default.Inbox
        DockItem.Plan -> Icons.Default.CalendarMonth
        DockItem.Browse -> Icons.Default.FolderOpen
        DockItem.Notes -> Icons.AutoMirrored.Filled.Notes
        DockItem.AllTasks -> Icons.AutoMirrored.Filled.List
        is DockItem.Project -> Icons.Default.FolderOpen
    }

fun DockItem.title(nav: Navigation?): String =
    when (this) {
        DockItem.Today -> "Today"
        DockItem.Inbox -> "Inbox"
        DockItem.Plan -> "Plan"
        DockItem.Browse -> "Browse"
        DockItem.Notes -> "Notes"
        DockItem.AllTasks -> "All tasks"
        is DockItem.Project -> nav?.projects?.firstOrNull { it.id == id }?.name ?: "Project"
    }

/** The composer as it opens: its line, and where the task goes. */
private data class Capture(val text: String, val place: CapturePlace)

/** The list a task added over a dock screen belongs to; null where that is the Inbox. */
private fun DockItem.scope(): Scope? =
    when (this) {
        DockItem.Today -> Scope.Today
        is DockItem.Project -> Scope.Project(id)
        else -> null
    }

/** The dock item a back-stack entry shows, if it is one. */
private fun NavBackStackEntry.dockItem(): DockItem? {
    val route = destination.route ?: return null
    return if (route == "dock/project/{id}") {
        arguments?.getString("id")?.let { DockItem.Project(it) }
    } else {
        DockItem.parse(route)
    }
}

/**
 * The app: the dock (bottom bar, set in Settings), a top bar with search, undo, sync and a
 * menu (redo, settings), and the + button to capture.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun App(
    session: Session,
    prefs: Prefs,
    links: MutableStateFlow<Link?>,
) {
    val nav = rememberNavController()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val actions =
        remember(session) {
            AppActions(
                session,
                prefs,
                snackbar,
                scope,
                openTask = { id -> nav.navigate("task/$id") },
                openNote = { id, edit -> nav.navigate("note/$id?edit=$edit") },
                go = { route -> nav.navigate(route) },
            )
        }
    var capture by remember { mutableStateOf<Capture?>(null) }
    var share by remember { mutableStateOf<Shared?>(null) }
    var search by rememberSaveable { mutableStateOf<String?>(null) }
    // The day a link asked the plan to show; the plan takes it from here.
    var planDate by remember { mutableStateOf<String?>(null) }
    val entry by nav.currentBackStackEntryAsState()
    val route = entry?.destination?.route
    val dockAll by prefs.dock.collectAsState()
    val own by session.ownSync.collectAsState()
    val team by session.teamSync.collectAsState()
    // The first dock item opens at launch; a later change of the dock shows from the next.
    val start = remember { dockAll.first().route() }

    CompositionLocalProvider(LocalActions provides actions) {
        val navigation by rememberRead { navigation(Session.day()) }
        val navData = navigation?.getOrNull()
        // A pinned project that no longer exists is hidden, and comes back with it.
        val dock =
            dockAll.filter { item ->
                item !is DockItem.Project || navData == null || navData.projects.any { it.id == item.id }
            }
        val tab = entry?.dockItem()?.takeIf { it in dock }
        // A project, epic, tag or view opened from Browse.
        val list = entry?.takeIf { route?.startsWith("scope/") == true }?.arguments?.getString("scope")?.let(::scopeOf)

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

        // A dock item goes to its tab; anything else on top of what is open.
        fun openPlace(place: String) {
            search = null
            val item = DockItem.parse(place)
            if (item != null && item in dock) {
                nav.navigate(item.route()) {
                    popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                    launchSingleTop = true
                    restoreState = true
                }
            } else {
                nav.navigate(place)
            }
        }

        // Links from notifications, the share sheet, widgets, shortcuts and the sign-in.
        val link by links.collectAsState()
        LaunchedEffect(link) {
            when (val l = link ?: return@LaunchedEffect) {
                is Link.Task -> nav.navigate("task/${l.id}")
                // From outside (the New task shortcut) it goes to the Inbox, as the iPhone's
                // Add Task shortcut; from the + button it goes where the screen is.
                is Link.Capture -> capture = Capture(l.text, CapturePlace(null, null, false))
                is Link.Share -> share = l.shared
                is Link.Place -> openPlace(l.place)
                is Link.Day -> {
                    planDate = l.date
                    openPlace(DockItem.Plan.route())
                }
                is Link.SignedIn -> {
                    nav.navigate(if (SignInFlow.space == SyncSpace.TEAM) "team" else "sync") { launchSingleTop = true }
                    runCatching { SignInFlow.finish(session, l.url) }
                        .onSuccess { snackbar.showSnackbar("Signed in") }
                        .onFailure { snackbar.showSnackbar(describe(it)) }
                }
            }
            links.value = null
        }

        Scaffold(
            snackbarHost = { SnackbarHost(snackbar) },
            topBar = {
                TopAppBar(
                    title = {
                        if (search != null && tab != null) {
                            TextField(
                                search!!,
                                { search = it },
                                placeholder = { Text(if (tab == DockItem.Notes) "Search notes" else "Search tasks") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                colors =
                                    TextFieldDefaults.colors(
                                        focusedContainerColor = Color.Transparent,
                                        unfocusedContainerColor = Color.Transparent,
                                    ),
                            )
                        } else {
                            Text(tab?.title(navData) ?: titleFor(route, entry?.arguments?.getString("title")), maxLines = 1)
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
                        val undo by rememberRead { undoState() }
                        val can = undo?.getOrNull()
                        IconButton(
                            onClick = { actions.quiet { undo() } },
                            enabled = can?.canUndo ?: true,
                        ) { Icon(Icons.AutoMirrored.Filled.Undo, "Undo") }
                        if (route != "sync") {
                            IconButton(onClick = { nav.navigate("sync") }) { SyncIcon(syncHealth(own, team)) }
                        }
                        var menu by remember { mutableStateOf(false) }
                        Box {
                            IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More") }
                            DropdownMenu(menu, onDismissRequest = { menu = false }) {
                                DropdownMenuItem(
                                    text = { Text("Redo") },
                                    leadingIcon = { Icon(Icons.AutoMirrored.Filled.Redo, null) },
                                    enabled = can?.canRedo ?: false,
                                    onClick = {
                                        menu = false
                                        actions.quiet { redo() }
                                    },
                                )
                                if (route != "settings") {
                                    DropdownMenuItem(
                                        text = { Text("Settings") },
                                        leadingIcon = { Icon(Icons.Default.Settings, null) },
                                        onClick = {
                                            menu = false
                                            nav.navigate("settings")
                                        },
                                    )
                                }
                            }
                        }
                    },
                )
            },
            bottomBar = {
                if (tab != null) {
                    NavigationBar {
                        for (item in dock) {
                            NavigationBarItem(
                                selected = item == tab,
                                onClick = {
                                    search = null
                                    nav.navigate(item.route()) {
                                        popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                                        launchSingleTop = true
                                        restoreState = true
                                    }
                                },
                                icon = { if (item == DockItem.Inbox) InboxIcon(item.icon(), navData) else Icon(item.icon(), null) },
                                label = { Text(item.title(navData), maxLines = 1) },
                            )
                        }
                    }
                }
            },
            floatingActionButton = {
                if ((tab != null && search == null) || list != null) {
                    FloatingActionButton(onClick = {
                        if (tab == DockItem.Notes) {
                            scope.launch {
                                runCatching {
                                    session.io { createNote(NewNoteInput(title = "", body = "", folderId = null, taskId = null)) }
                                }.onSuccess { actions.openNote(it, true) }.onFailure { snackbar.showSnackbar(describe(it)) }
                            }
                        } else {
                            val trail = listOfNotNull(list ?: tab?.scope()).map { CaptureOrigin.List(it) }
                            actions.quietThen({ capturePlace(trail) }) { capture = Capture("", it) }
                        }
                    }) { Icon(Icons.Default.Add, if (tab == DockItem.Notes) "New note" else "Add a task") }
                }
            },
        ) { padding ->
            Box(Modifier.padding(padding)) {
                Routes(nav, start, search, planDate, planShown = { planDate = null })
            }
        }
        share?.let { shared -> ShareSheet(shared, onDismiss = { share = null }) }
        capture?.let { CaptureSheet(it.text, it.place, onDismiss = { capture = null }) }
    }
}

/** The sync button's icon: one's own tasks and the team's at a glance. */
@Composable
private fun SyncIcon(health: SyncHealth) {
    when (health) {
        SyncHealth.SYNCING -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
        SyncHealth.UPDATE_NEEDED -> Icon(Icons.Default.SyncProblem, "Sync: an update is needed", tint = Theme.colors.high)
        SyncHealth.FAILED -> Icon(Icons.Default.CloudOff, "Sync failed", tint = Theme.colors.danger)
        SyncHealth.UP_TO_DATE -> Icon(Icons.Default.CloudDone, "Sync: up to date")
        SyncHealth.OFF -> Icon(Icons.Default.Cloud, "Sync: not set up")
    }
}

/** The Inbox tab's icon, with how many captures wait there. */
@Composable
private fun InboxIcon(
    icon: ImageVector,
    nav: Navigation?,
) {
    val inbox = nav?.counts?.inbox ?: 0u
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
        route.startsWith("notes") -> title ?: "Notes"
        route == "settings" -> "Settings"
        route == "sync" -> "Sync"
        route == "team" -> "Team"
        route == "newproject" -> "New project"
        else -> DockItem.parse(route)?.title(null) ?: ""
    }

@Composable
private fun Routes(
    nav: NavHostController,
    start: String,
    search: String?,
    planDate: String?,
    planShown: () -> Unit,
) {
    val open = { scope: Scope, title: String, board: Boolean -> nav.navigate(scopeRoute(scope, title, board)) }
    NavHost(nav, startDestination = start) {
        composable(DockItem.Today.route()) {
            if (search != null) SearchResults(search) else TodayScreen(openPlan = { nav.navigate(DockItem.Plan.route()) })
        }
        composable(DockItem.Inbox.route()) { if (search != null) SearchResults(search) else InboxScreen() }
        composable(DockItem.Plan.route()) { if (search != null) SearchResults(search) else PlanScreen(planDate, planShown) }
        composable(DockItem.Browse.route()) { if (search != null) SearchResults(search) else BrowseScreen(open) }
        composable(DockItem.AllTasks.route()) { if (search != null) SearchResults(search) else ScopeScreen(Scope.All, false) }
        composable(DockItem.Notes.route()) { NotesScreen(search.orEmpty(), folderId = null) }
        composable(
            "dock/project/{id}",
            arguments = listOf(navArgument("id") { type = NavType.StringType }),
        ) { e ->
            if (search != null) SearchResults(search) else ScopeScreen(Scope.Project(e.arguments?.getString("id").orEmpty()), false)
        }
        composable(
            "notes/{folder}?title={title}",
            arguments =
                listOf(
                    navArgument("folder") { type = NavType.StringType },
                    navArgument("title") {
                        type = NavType.StringType
                        nullable = true
                    },
                ),
        ) { e -> NotesScreen("", folderId = e.arguments?.getString("folder")) }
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
        composable(
            "note/{id}?edit={edit}",
            arguments =
                listOf(
                    navArgument("id") { type = NavType.StringType },
                    navArgument("edit") {
                        type = NavType.BoolType
                        defaultValue = false
                    },
                ),
        ) { e ->
            NoteScreen(
                e.arguments?.getString("id").orEmpty(),
                startEditing = e.arguments?.getBoolean("edit") ?: false,
                onDeleted = { nav.popBackStack() },
            )
        }
        composable("newproject") {
            NewProjectScreen(onCreated = { id, name ->
                nav.popBackStack()
                nav.navigate(scopeRoute(Scope.Project(id), name))
            })
        }
        composable("sync") { SyncScreen(openTeam = { nav.navigate("team") }) }
        composable("team") { TeamScreen() }
        composable("settings") {
            SettingsScreen(openSync = { nav.navigate("sync") }, openTeam = { nav.navigate("team") })
        }
    }
}
