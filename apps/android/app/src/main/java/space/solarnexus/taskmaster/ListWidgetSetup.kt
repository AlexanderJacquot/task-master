package space.solarnexus.taskmaster

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.ui.Message
import space.solarnexus.taskmaster.ui.TaskMasterTheme
import uniffi.taskmaster_mobile.Navigation

/** One list a Tasks widget can show: its key (the iPhone's ListEntity id) and name. */
data class ListChoice(
    val key: String,
    val name: String,
    val section: String,
    val depth: Int = 0,
)

/** Every list a Tasks widget can show, in the order Browse lists them. */
fun listChoices(nav: Navigation): List<ListChoice> =
    buildList {
        add(ListChoice("inbox", "Inbox", "Lists"))
        add(ListChoice("today", "Today", "Lists"))
        add(ListChoice("all", "All tasks", "Lists"))
        for (p in nav.projects) {
            add(ListChoice("project:${p.id}", p.name, if (p.team) "Team projects" else "Projects", p.depth.toInt()))
        }
        for (t in nav.tags) add(ListChoice("tag:${t.id}", "#${t.name}", "Tags"))
        for (v in nav.views) add(ListChoice("view:${v.id}", v.name, "Saved views"))
    }

/**
 * Opens when a Tasks widget is placed, or from its settings: pick the list it shows.
 * Leaving without a pick removes a widget just placed (Android's rule for this screen).
 */
class ListWidgetSetup : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val widgetId =
            intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
                ?: AppWidgetManager.INVALID_APPWIDGET_ID
        val done = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
        setResult(RESULT_CANCELED, done)
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }
        val session = taskMaster.session.getOrNull()
        setContent {
            TaskMasterTheme {
                Scaffold(topBar = { TopAppBar(title = { Text("Show in the widget") }) }) { padding ->
                    if (session == null) {
                        Message("The database could not be opened", "Open Task Master to see why.")
                        return@Scaffold
                    }
                    var choices by remember { mutableStateOf<Result<List<ListChoice>>?>(null) }
                    LaunchedEffect(Unit) {
                        choices = runCatching { session.io { listChoices(navigation(Session.day())) } }
                    }
                    val current = Widgets.list(this, widgetId)?.first
                    choices?.fold(
                        onSuccess = { list ->
                            Choices(list, current, Modifier.padding(padding)) { choice ->
                                Widgets.setList(this, widgetId, choice.key, choice.name)
                                session.scope.launch { inBackground { Widgets.update(this@ListWidgetSetup, it) } }
                                setResult(RESULT_OK, done)
                                finish()
                            }
                        },
                        onFailure = { Message("The lists could not be read", describe(it)) },
                    )
                }
            }
        }
    }
}

@Composable
private fun Choices(
    list: List<ListChoice>,
    current: String?,
    modifier: Modifier,
    pick: (ListChoice) -> Unit,
) {
    LazyColumn(modifier.fillMaxSize()) {
        var section: String? = null
        for (choice in list) {
            if (choice.section != section) {
                section = choice.section
                item(key = "section:${choice.section}") {
                    Text(
                        choice.section,
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp),
                    )
                }
            }
            item(key = choice.key) {
                ListItem(
                    modifier = Modifier.clickable { pick(choice) }.padding(start = (choice.depth * 16).dp),
                    supportingContent = if (choice.key == current) ({ Text("Shown now") }) else null,
                ) { Text(choice.name) }
            }
        }
    }
}
