package space.solarnexus.taskmaster

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ListItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.ui.Modifier
import kotlinx.coroutines.launch
import space.solarnexus.taskmaster.ui.TaskMasterTheme

/**
 * Opens when a Calendar widget is placed, or from its settings: a day, three days or the
 * month. Leaving without a pick removes a widget just placed (Android's rule for this
 * screen); one placed before there was a choice shows the day.
 */
class CalendarWidgetSetup : ComponentActivity() {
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
        val current = Widgets.pickedSpan(this, widgetId)
        setContent {
            TaskMasterTheme {
                Scaffold(topBar = { TopAppBar(title = { Text("Show in the widget") }) }) { padding ->
                    Column(Modifier.padding(padding)) {
                        for (span in CalendarSpan.entries) {
                            ListItem(
                                modifier =
                                    Modifier.clickable {
                                        Widgets.setSpan(this@CalendarWidgetSetup, widgetId, span)
                                        session?.scope?.launch { inBackground { Widgets.update(this@CalendarWidgetSetup, it) } }
                                        setResult(RESULT_OK, done)
                                        finish()
                                    },
                                supportingContent = {
                                    Text(if (span == current) "${span.about} · Shown now" else span.about)
                                },
                            ) { Text(span.title) }
                        }
                    }
                }
            }
        }
    }
}
