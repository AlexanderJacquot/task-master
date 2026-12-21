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

    /** A screen of the app: a dock item's key ("today", "inbox", "plan") or a route. */
    data class Place(val place: String) : Link

    companion object {
        /**
         * Reads a `taskmaster://` link, the same as the iPhone's: `task/<id>`, `inbox`,
         * `today`, `day` (the plan). The sign-in return is `oidc/callback`.
         */
        fun parse(uri: android.net.Uri): Link? {
            if (uri.scheme != "taskmaster") return null
            return when (uri.host) {
                "oidc" -> SignedIn(uri.toString())
                "task" -> uri.pathSegments.firstOrNull()?.let(::Task)
                "inbox" -> Place("inbox")
                "today" -> Place("today")
                "day" -> Place("plan")
                else -> null
            }
        }
    }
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
                    onSuccess = { App(it, taskMaster.prefs, links) },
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
                intent.action == Intent.ACTION_VIEW && intent.data != null -> Link.parse(intent.data!!)
                intent.hasExtra(Reminders.EXTRA_TASK) -> Link.Task(intent.getStringExtra(Reminders.EXTRA_TASK)!!)
                else -> null
            }
        if (link != null) links.value = link
    }
}
