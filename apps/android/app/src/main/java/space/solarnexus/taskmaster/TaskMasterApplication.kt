package space.solarnexus.taskmaster

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.launch

/** Opens the database once per process and follows the app to the front and back. */
class TaskMasterApplication : Application() {
    /** The process's session; opening it can fail (a damaged database), so screens check. */
    val session: Result<Session> by lazy { runCatching { Session.open(this) } }

    /** What the person set on this phone only: the dock, the search options. */
    val prefs: Prefs by lazy { Prefs.open(this) }

    /** A screen of the app is showing; work in the background leaves the core as it is then. */
    @Volatile
    var onScreen = false
        private set

    @OptIn(FlowPreview::class)
    override fun onCreate() {
        super.onCreate()
        val session = session.getOrNull() ?: return
        Reminders.createChannel(this)
        quietly { session.start() }
        quietly { SyncJob.schedule(this) }
        quietly { Shortcuts.publish(this) }
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    onScreen = true
                    session.resume()
                    session.kick()
                }

                override fun onStop(owner: LifecycleOwner) {
                    onScreen = false
                    session.suspend()
                }
            },
        )
        // Reminders and the widgets follow the data: redone a moment after the last change.
        session.scope.launch {
            session.dataVersion.debounce(1_500).collect {
                Reminders.schedule(this@TaskMasterApplication, session)
                quietly { Widgets.update(this@TaskMasterApplication, session) }
            }
        }
    }
}

/** The process's session, from any context. */
val android.content.Context.taskMaster: TaskMasterApplication
    get() = applicationContext as TaskMasterApplication
