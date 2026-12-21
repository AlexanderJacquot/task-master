package space.solarnexus.taskmaster

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import kotlinx.coroutines.flow.MutableStateFlow
import space.solarnexus.taskmaster.ui.App
import space.solarnexus.taskmaster.ui.Message
import space.solarnexus.taskmaster.ui.TaskMasterTheme

/** What another app or the system asked the app to do. */
sealed interface Link {
    data class Task(val id: String) : Link

    /** Text shared from another app: captured into the Inbox. */
    data class Capture(val text: String) : Link

    /** The identity provider sent the sign-in back. */
    data class SignedIn(val url: String) : Link
}

class MainActivity : ComponentActivity() {
    /** The last link not handled yet; the UI clears it. */
    val links = MutableStateFlow<Link?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) take(intent)
        val session = taskMaster.session
        setContent {
            TaskMasterTheme {
                session.fold(
                    onSuccess = { App(it, links) },
                    onFailure = { Message("The database could not be opened", describe(it)) },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    private fun take(intent: Intent?) {
        intent ?: return
        val link =
            when {
                intent.action == Intent.ACTION_SEND ->
                    listOfNotNull(intent.getStringExtra(Intent.EXTRA_SUBJECT), intent.getStringExtra(Intent.EXTRA_TEXT))
                        .joinToString(" ").trim().takeIf { it.isNotEmpty() }?.let { Link.Capture(it) }
                intent.action == Intent.ACTION_VIEW && intent.data?.scheme == "taskmaster" ->
                    Link.SignedIn(intent.dataString!!)
                intent.hasExtra(Reminders.EXTRA_TASK) -> Link.Task(intent.getStringExtra(Reminders.EXTRA_TASK)!!)
                else -> null
            }
        if (link != null) links.value = link
    }
}
