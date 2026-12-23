package space.solarnexus.taskmaster

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Work for a widget, a receiver or the sync job, which may run with no screen open: the
 * core was suspended when the app left the screen. Runs [body] on a background thread,
 * then leaves the database file complete again unless the app came back meanwhile.
 * Returns null when the database could not be opened.
 */
suspend fun <T> Context.inBackground(body: suspend (Session) -> T): T? {
    val app = taskMaster
    val session = app.session.getOrNull() ?: return null
    return withContext(Dispatchers.IO) {
        try {
            body(session)
        } finally {
            if (!app.onScreen) session.suspend()
        }
    }
}

/** Runs [body] in the background for a receiver, keeping the receiver alive until it ends. */
fun BroadcastReceiver.work(
    context: Context,
    body: suspend (Session) -> Unit,
) {
    val session = context.taskMaster.session.getOrNull() ?: return
    val done = goAsync()
    session.scope.launch {
        try {
            context.inBackground(body)
        } finally {
            done.finish()
        }
    }
}

/**
 * Sync while the app is closed (the iPhone's background app refresh): about every 15
 * minutes when there is a network, Android choosing the moment. Each round syncs, then
 * brings the reminders and the widgets up to date. Opening the app still syncs at once.
 */
class SyncJob : JobService() {
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val session = taskMaster.session.getOrNull() ?: return false
        running =
            session.scope.launch {
                try {
                    inBackground {
                        quietly { it.core.syncAll() }
                        Reminders.schedule(this@SyncJob, it)
                        Widgets.update(this@SyncJob, it)
                    }
                } finally {
                    jobFinished(params, false)
                }
            }
        return true
    }

    /** Android took the time back (the network went away): try again later. */
    override fun onStopJob(params: JobParameters): Boolean {
        running?.cancel()
        return true
    }

    companion object {
        private const val ID = 1
        private const val PERIOD_MS = 15 * 60 * 1000L

        /** Asks for the periodic round, once: asking again would restart its period. */
        fun schedule(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (jobs.getPendingJob(ID) != null) return
            val job =
                JobInfo.Builder(ID, ComponentName(context, SyncJob::class.java))
                    .setPeriodic(PERIOD_MS)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .build()
            jobs.schedule(job)
        }
    }
}
