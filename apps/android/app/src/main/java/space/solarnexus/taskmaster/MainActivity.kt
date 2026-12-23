package space.solarnexus.taskmaster

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.core.content.IntentCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import space.solarnexus.taskmaster.ui.App
import space.solarnexus.taskmaster.ui.Message
import space.solarnexus.taskmaster.ui.TaskMasterTheme

/** What another app or the system asked the app to do. */
sealed interface Link {
    data class Task(val id: String) : Link

    /** Opens the capture sheet with this text (a launcher shortcut gives none). */
    data class Capture(val text: String) : Link

    /** Text, a link or images shared from another app, to make a task of. */
    data class Share(val shared: Shared) : Link

    /** The identity provider sent the sign-in back. */
    data class SignedIn(val url: String) : Link

    /** The plan of a day (`YYYY-MM-DD`): the Calendar widget's days. */
    data class Day(val date: String) : Link

    /** A screen of the app: a dock item's key ("today", "inbox", "plan") or a route. */
    data class Place(val place: String) : Link

    companion object {
        /**
         * Reads a `taskmaster://` link, the same as the iPhone's: `task/<id>`, `inbox`,
         * `today`, `day` (the plan; `day?date=` that day's), `list/<key>?title=` (a widget's list), `capture`
         * (only opens the sheet: a link never adds a task by itself). The sign-in return
         * is `oidc/callback`.
         */
        fun parse(uri: android.net.Uri): Link? {
            if (uri.scheme != "taskmaster") return null
            return when (uri.host) {
                "oidc" -> SignedIn(uri.toString())
                "task" -> uri.pathSegments.firstOrNull()?.let(::Task)
                "inbox" -> Place("inbox")
                "today" -> Place("today")
                "day" -> {
                    val date = uri.getQueryParameter("date")
                    if (date != null && runCatching { java.time.LocalDate.parse(date) }.isSuccess) Day(date) else Place("plan")
                }
                "capture" -> Capture("")
                "list" -> {
                    val key = uri.pathSegments.firstOrNull() ?: return null
                    when (key) {
                        "inbox" -> Place("inbox")
                        "today" -> Place("today")
                        else -> {
                            val title = uri.getQueryParameter("title").orEmpty()
                            Place("scope/${android.net.Uri.encode(key)}?title=${android.net.Uri.encode(title)}")
                        }
                    }
                }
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
        if (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) {
            share(intent)
            return
        }
        val link =
            when {
                intent.action == Intent.ACTION_VIEW && intent.data != null -> Link.parse(intent.data!!)
                intent.hasExtra(Reminders.EXTRA_TASK) -> Link.Task(intent.getStringExtra(Reminders.EXTRA_TASK)!!)
                else -> null
            }
        if (link != null) links.value = link
    }

    /**
     * Text, a link or images from another app's share sheet. The images are copied now,
     * while the grant to read them lasts, then the share sheet opens over the app.
     */
    private fun share(intent: Intent) {
        val streams =
            if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            } else {
                listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            }
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)
        lifecycleScope.launch {
            val images =
                withContext(Dispatchers.IO) {
                    streams.take(Shared.MAX_IMAGES).mapNotNull { uri ->
                        runCatching { Attachments.copyIn(this@MainActivity, uri).first }
                            .onFailure { Log.w("TaskMaster", "could not read a shared file", it) }
                            .getOrNull()
                    }
                }
            val shared = Shared.read(subject, text, images)
            when {
                shared.title.isNotEmpty() || shared.images.isNotEmpty() -> links.value = Link.Share(shared)
                streams.isNotEmpty() ->
                    Toast.makeText(this@MainActivity, "The shared images could not be read.", Toast.LENGTH_LONG).show()
            }
        }
    }
}
