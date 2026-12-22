import AppIntents
import SwiftUI
import TaskMasterKit
import WidgetKit

/// The home and lock screen widgets, the same three as Android's (docs/phone-features.md):
/// - Today (docs/ios-plan.md P5): the open tasks for today with a checkbox each (a
///   `CompleteTaskIntent`, run here without opening the app), and a tap that opens Today;
/// - Tasks: the same for a list picked in the widget's settings (`TaskListConfiguration`);
/// - Calendar (CalendarWidget.swift): the day from now on, three days or the month, with all
///   that is on the calendar.
/// Plain layout until the design pass.
@main
struct TaskMasterWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        TaskListWidget()
        CalendarWidget()
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "today", provider: TodayProvider()) { entry in
            TodayView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(AppLink.today.url)
        }
        .configurationDisplayName("Today")
        .description("Today's open tasks; tick one off from here.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct TodayEntry: TimelineEntry {
    let date: Date
    let tasks: [TaskRow]
    let open: Int
    let error: String?
    var title = "Today"
    var empty = "Nothing left for today."
    var link = AppLink.today.url
}

/// A list's open top-level tasks, or the sentence to show instead.
private func openTasks(_ scope: Scope) -> (tasks: [TaskRow], error: String?) {
    do {
        let core = try IntentStore.core()
        try? core.resume()
        let open = try core.list(scope: scope, day: IntentStore.day).compactMap { row -> TaskRow? in
            guard case .task(let task) = row, task.depth == 0, !task.stage.isClosed else { return nil }
            return task
        }
        return (open, nil)
    } catch {
        return ([], (error as? AppError)?.message ?? "\(error)")
    }
}

/// After midnight: a new day changes what a list holds. The app and the checkbox reload
/// the widgets sooner.
var afterMidnight: TimelineReloadPolicy {
    Calendar.current.nextDate(after: Date(), matching: DateComponents(hour: 0, minute: 1), matchingPolicy: .nextTime)
        .map { .after($0) } ?? .atEnd
}

struct TodayProvider: TimelineProvider {
    func placeholder(in context: Context) -> TodayEntry {
        TodayEntry(date: Date(), tasks: [], open: 0, error: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        completion(entry())
    }

    /// Read now, and again after midnight (a new day changes what Today holds). The app
    /// and the checkbox reload it sooner.
    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        completion(Timeline(entries: [entry()], policy: afterMidnight))
    }

    private func entry() -> TodayEntry {
        let (tasks, error) = openTasks(.today)
        return TodayEntry(date: Date(), tasks: tasks, open: tasks.count, error: error)
    }
}

struct TodayView: View {
    let entry: TodayEntry
    @Environment(\.widgetFamily) private var family

    private var limit: Int {
        switch family {
        case .systemSmall, .accessoryRectangular: 3
        case .systemLarge: 9
        default: 4
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Link(destination: entry.link) {
                Text(entry.open == 0 ? entry.title : "\(entry.title) · \(entry.open)")
                    .font(.headline)
                    .lineLimit(1)
            }
            if let error = entry.error {
                Text(error).font(.caption).foregroundStyle(.secondary)
            } else if entry.tasks.isEmpty {
                Text(entry.empty).font(.caption).foregroundStyle(.secondary)
            }
            ForEach(entry.tasks.prefix(limit)) { task in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Button(intent: CompleteTaskIntent(task: TaskEntity(id: task.id, title: task.title))) {
                        Image(systemName: "circle")
                    }
                    .buttonStyle(.plain)
                    Link(destination: AppLink.task(id: task.id).url) {
                        Text(task.title).lineLimit(1)
                            .foregroundStyle(task.overdue ? .red : .primary)
                    }
                }
                .font(.subheadline)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Tasks: a list picked in the widget's settings

struct TaskListWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "list", intent: TaskListConfiguration.self, provider: TaskListProvider()) { entry in
            TodayView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(entry.link)
        }
        .configurationDisplayName("Tasks")
        .description("The open tasks of a list you pick: Inbox, a project, a tag or a saved view.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct TaskListProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TodayEntry {
        TodayEntry(date: Date(), tasks: [], open: 0, error: nil, title: "Inbox", empty: "Nothing open here.")
    }

    func snapshot(for configuration: TaskListConfiguration, in context: Context) async -> TodayEntry {
        entry(configuration)
    }

    func timeline(for configuration: TaskListConfiguration, in context: Context) async -> Timeline<TodayEntry> {
        Timeline(entries: [entry(configuration)], policy: afterMidnight)
    }

    private func entry(_ configuration: TaskListConfiguration) -> TodayEntry {
        let list = configuration.list ?? .inbox
        guard let scope = Scope(listKey: list.id) else {
            return TodayEntry(
                date: Date(), tasks: [], open: 0, error: "Pick a list in the widget's settings.", title: list.name)
        }
        let (tasks, error) = openTasks(scope)
        let link: URL =
            switch scope {
            case .inbox: AppLink.inbox.url
            case .today: AppLink.today.url
            default: AppLink.list(key: list.id, title: list.name).url
            }
        return TodayEntry(
            date: Date(), tasks: tasks, open: tasks.count, error: error, title: list.name,
            empty: "Nothing open here.", link: link)
    }
}
