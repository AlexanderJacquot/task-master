package space.solarnexus.taskmaster

import android.content.Context
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import uniffi.taskmaster_mobile.AppException
import uniffi.taskmaster_mobile.Core
import uniffi.taskmaster_mobile.Day
import uniffi.taskmaster_mobile.Listener
import uniffi.taskmaster_mobile.SyncSpace
import uniffi.taskmaster_mobile.SyncStatus
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * The app's one connection to the Rust core (crates/mobile): the database, sync, and the
 * news that something changed. Screens read [dataVersion], [ownSync] and [teamSync] and call the
 * core off the main thread through [io].
 */
class Session(val core: Core) {
    private val _dataVersion = MutableStateFlow(0L)

    /** Grows after every change to the data, from this phone or from sync. */
    val dataVersion: StateFlow<Long> = _dataVersion.asStateFlow()

    private val statuses = SyncSpace.entries.associateWith { MutableStateFlow(core.syncStatus(it)) }

    /** The last state the core announced of the connection one's own tasks sync over. */
    val ownSync: StateFlow<SyncStatus> = sync(SyncSpace.PERSONAL)

    /** The same of the team's connection (ADR 055). */
    val teamSync: StateFlow<SyncStatus> = sync(SyncSpace.TEAM)

    fun sync(space: SyncSpace): StateFlow<SyncStatus> = statuses.getValue(space).asStateFlow()

    /** Work that outlives a screen (sync calls, reminders). */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    init {
        // Rust calls these from its own threads; StateFlow is safe to set from any.
        core.setListener(
            object : Listener {
                override fun dataChanged() = _dataVersion.update { it + 1 }

                override fun syncChanged(
                    space: SyncSpace,
                    status: SyncStatus,
                ) = took(space, status)
            },
        )
    }

    /** Starts background sync. Once, when the app starts. */
    fun start() = core.start()

    /** Runs a core call on a background thread: some use the network, all use SQLite. */
    suspend fun <T> io(body: Core.() -> T): T = withContext(Dispatchers.IO) { core.body() }

    /** Takes a sync status the core returned (connect, join), as the listener would. */
    fun took(
        space: SyncSpace,
        status: SyncStatus,
    ) {
        statuses.getValue(space).value = status
    }

    /** The app is going to the background: leave the database file complete. */
    fun suspend() = runCatching { core.suspend() }

    /** The app is back: pick up changes from other processes, and sync soon. */
    fun resume() = runCatching { core.resume() }

    /** Asks for a sync round soon (the app came to the front). */
    fun kick() = core.syncKick()

    companion object {
        /** The user's calendar day, which "today" and "overdue" count from. */
        fun day(now: ZonedDateTime = ZonedDateTime.now()): Day =
            Day(today = now.toLocalDate().toString(), utcOffsetMin = now.offset.totalSeconds / 60)

        fun today(): LocalDate = LocalDate.now(ZoneId.systemDefault())

        fun open(context: Context): Session {
            val dir = File(context.filesDir, "data")
            val name = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android phone"
            return Session(Core.open(dir.absolutePath, name))
        }
    }
}

/** The sentence to show the user for a failed call. */
fun describe(error: Throwable): String =
    when (error) {
        is AppException.Invalid -> error.message
        is AppException.NotFound -> error.message
        is AppException.Internal -> error.message
        else -> error.message
    } ?: error.toString()

/**
 * Runs [block] and logs a failure instead of throwing it: for calls that may fail without
 * anything to tell the person (a calendar refresh, opening a link). Cancellation still goes through.
 */
inline fun quietly(block: () -> Unit) {
    try {
        block()
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (e: Exception) {
        android.util.Log.w("TaskMaster", "ignored failure", e)
    }
}
