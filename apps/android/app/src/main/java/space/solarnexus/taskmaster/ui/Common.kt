package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.Prefs
import space.solarnexus.taskmaster.Session
import space.solarnexus.taskmaster.describe
import space.solarnexus.taskmaster.quietly
import uniffi.taskmaster_mobile.Core
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/**
 * What every screen needs: the session, and a way to run an edit off the main thread that
 * reports a failure (or offers Undo) in the snackbar.
 */
class AppActions(
    val session: Session,
    /** The phone-only settings (dock, search options). */
    val prefs: Prefs,
    private val snackbar: SnackbarHostState,
    private val scope: CoroutineScope,
    /** Opens a task's page. */
    val openTask: (String) -> Unit,
    /** Opens a note's page; `edit` opens it in the editor. */
    val openNote: (String, Boolean) -> Unit = { _, _ -> },
    /** Goes to a route of the app (a screen, a scope). */
    val go: (String) -> Unit = {},
) {
    /** Runs an edit; `undo` names it in a snackbar with an Undo button. */
    fun run(
        undo: String? = null,
        body: Core.() -> Unit,
    ) {
        scope.launch {
            val failed = runCatching { session.io(body) }.exceptionOrNull()
            if (failed != null) {
                snackbar.showSnackbar(describe(failed), duration = SnackbarDuration.Long)
            } else if (undo != null) {
                val result = snackbar.showSnackbar(undo, actionLabel = "Undo", duration = SnackbarDuration.Long)
                if (result == SnackbarResult.ActionPerformed) {
                    runCatching { session.io { undo() } }.onFailure { snackbar.showSnackbar(describe(it)) }
                }
            }
        }
    }

    /** Runs a call off the main thread and says what went wrong, if anything; no undo offered. */
    fun quiet(body: Core.() -> Unit) {
        scope.launch { runCatching { session.io(body) }.onFailure { snackbar.showSnackbar(describe(it)) } }
    }

    /** Runs a call, then [then] with its answer on the main thread; a failure goes to the snackbar. */
    fun <T> quietThen(
        body: Core.() -> T,
        then: (T) -> Unit,
    ) {
        scope.launch {
            runCatching { session.io(body) }.onSuccess(then).onFailure { snackbar.showSnackbar(describe(it)) }
        }
    }

    /** Pull to refresh: a sync round now, and the calendar. */
    suspend fun refresh() {
        runCatching { session.io { syncNow() } }.onSuccess(session::took)
        quietly { session.io { refreshCalendar() } }
    }

    /** Shows a message in the snackbar. */
    fun say(message: String) {
        scope.launch { snackbar.showSnackbar(message) }
    }
}

val LocalActions = staticCompositionLocalOf<AppActions> { error("no AppActions") }

/**
 * A core read, run again after every change to the data (and when [keys] change). Null
 * until the first answer.
 */
@Composable
fun <T> rememberRead(
    vararg keys: Any?,
    read: Core.() -> T,
): State<Result<T>?> {
    val session = LocalActions.current.session
    val version by session.dataVersion.collectAsState()
    return produceState<Result<T>?>(null, version, *keys) {
        value = runCatching { session.io(read) }
    }
}

/** Draws a read's answer, a spinner before it, or what went wrong. */
@Composable
fun <T> Loaded(
    result: Result<T>?,
    content: @Composable (T) -> Unit,
) {
    when {
        result == null ->
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        result.isFailure -> Message(describe(result.exceptionOrNull()!!))
        else -> content(result.getOrThrow())
    }
}

/** A sentence in the middle of an empty screen. */
@Composable
fun Message(
    text: String,
    detail: String? = null,
) {
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text, style = MaterialTheme.typography.titleMedium, color = Theme.colors.ink, textAlign = TextAlign.Center)
        if (detail != null) {
            Text(
                detail,
                style = MaterialTheme.typography.bodyMedium,
                color = Theme.colors.ink2,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

/** The small label over a section ("Subtasks", "Overdue"). */
@Composable
fun SectionLabel(
    title: String,
    detail: String? = null,
    color: Color = Theme.colors.ink,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = color)
        if (detail != null) Text(detail, style = MaterialTheme.typography.bodySmall, color = Theme.colors.ink2)
    }
}

/** A small rounded label (a status, a tag, a date). */
@Composable
fun Chip(
    text: String,
    ground: Color,
    ink: Color,
    modifier: Modifier = Modifier,
) {
    Text(
        text,
        style = MaterialTheme.typography.labelMedium,
        color = ink,
        maxLines = 1,
        modifier = modifier.background(ground, RoundedCornerShape(6.dp)).padding(horizontal = 7.dp, vertical = 2.dp),
    )
}

/** Dates as the lists show them: Today, Tomorrow, Yesterday, a weekday this week, or "12 Mar". */
fun friendlyDate(
    iso: String,
    today: LocalDate = Session.today(),
): String {
    val date = runCatching { LocalDate.parse(iso) }.getOrNull() ?: return iso
    val days = date.toEpochDay() - today.toEpochDay()
    return when {
        days == 0L -> "Today"
        days == 1L -> "Tomorrow"
        days == -1L -> "Yesterday"
        days in 2..6 -> date.format(DateTimeFormatter.ofPattern("EEEE", Locale.getDefault()))
        date.year == today.year -> date.format(DateTimeFormatter.ofPattern("d MMM", Locale.getDefault()))
        else -> date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    }
}

/** A Unix ms time as a clock time ("14:30"). */
fun clock(ms: Long): String =
    Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).toLocalTime()
        .format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))

/** A Unix ms time as a date and time. */
fun dateTime(ms: Long): String =
    Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault())
        .format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT))

/** How long ago, roughly ("just now", "5 min ago", "3 h ago", or the date). */
fun ago(ms: Long): String {
    val seconds = (System.currentTimeMillis() - ms) / 1000
    return when {
        seconds < 60 -> "just now"
        seconds < 3600 -> "${seconds / 60} min ago"
        seconds < 86_400 -> "${seconds / 3600} h ago"
        else -> dateTime(ms)
    }
}

/** An estimate in minutes as "45 min" or "1 h 30". */
fun duration(minutes: Long): String =
    when {
        minutes < 60 -> "$minutes min"
        minutes % 60 == 0L -> "${minutes / 60} h"
        else -> "${minutes / 60} h ${"%02d".format(minutes % 60)}"
    }

/** Pull to refresh, as on the iPhone: a sync round now, and the calendar. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun Refreshable(content: @Composable () -> Unit) {
    val actions = LocalActions.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var refreshing by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.material3.pulltorefresh.PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            scope.launch {
                refreshing = true
                actions.refresh()
                refreshing = false
            }
        },
        modifier = Modifier.fillMaxSize(),
    ) { content() }
}
