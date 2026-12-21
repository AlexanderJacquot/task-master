import AppIntents
import SwiftUI
import TaskMasterKit
import WidgetKit

/// The home and lock screen widgets, the same three as Android's (docs/phone-features.md):
/// - Today (docs/ios-plan.md P5): the open tasks for today with a checkbox each (a
///   `CompleteTaskIntent`, run here without opening the app), and a tap that opens Today;
/// - Tasks: the same for a list picked in the widget's settings (`TaskListConfiguration`);
/// - Calendar: today's plan from now on, blocks and events, moving on as they end.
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
private var afterMidnight: TimelineReloadPolicy {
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

// MARK: - Calendar: today's plan from now on

struct CalendarWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "calendar", provider: CalendarProvider()) { entry in
            CalendarView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(AppLink.dayPlan.url)
        }
        .configurationDisplayName("Calendar")
        .description("Today's plan: what is on now and next, blocks and events.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct CalendarEntry: TimelineEntry {
    let date: Date
    /// Today's all-day events.
    let allDay: [String]
    /// What has not ended at `date`.
    let ahead: [AgendaSlot]
    let error: String?
}

struct CalendarProvider: TimelineProvider {
    func placeholder(in context: Context) -> CalendarEntry {
        CalendarEntry(date: Date(), allDay: [], ahead: [], error: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (CalendarEntry) -> Void) {
        let (allDay, slots, error) = read()
        completion(CalendarEntry(date: Date(), allDay: allDay, ahead: Agenda.ahead(slots, now: Session.ms(Date())), error: error))
    }

    /// One entry now and one at each start and end left today, so "Now" moves on without
    /// the app; read again after midnight (the app reloads it sooner after a change).
    func getTimeline(in context: Context, completion: @escaping (Timeline<CalendarEntry>) -> Void) {
        let (allDay, slots, error) = read()
        let now = Date()
        let dates = [now] + Agenda.changes(slots, after: Session.ms(now)).map { Date(timeIntervalSince1970: Double($0) / 1000) }
        let entries = dates.map { date in
            CalendarEntry(date: date, allDay: allDay, ahead: Agenda.ahead(slots, now: Session.ms(date)), error: error)
        }
        completion(Timeline(entries: entries, policy: afterMidnight))
    }

    /// The phone's copy of today's calendar: a widget never goes to the network for it.
    private func read() -> (allDay: [String], slots: [AgendaSlot], error: String?) {
        do {
            let core = try IntentStore.core()
            try? core.resume()
            let day = IntentStore.day
            let blocks = try core.dayBlocks(date: day.today, day: day)
            let events = (try? core.dayEvents(date: day.today, day: day)) ?? []
            return (events.filter { $0.startAt == nil }.map(\.title), Agenda.slots(blocks: blocks, events: events), nil)
        } catch {
            return ([], [], (error as? AppError)?.message ?? "\(error)")
        }
    }
}

struct CalendarView: View {
    let entry: CalendarEntry
    @Environment(\.widgetFamily) private var family

    private var limit: Int {
        switch family {
        case .systemSmall, .accessoryRectangular: 3
        case .systemLarge: 9
        default: 4
        }
    }

    private var rows: [(time: String, title: String, now: Bool, link: URL)] {
        let ms = Session.ms(entry.date)
        let allDay = entry.allDay.map { (time: "All day", title: $0, now: false, link: AppLink.dayPlan.url) }
        let timed = entry.ahead.map { slot in
            (
                time: slot.start <= ms ? "Now" : clockTime(slot.start), title: slot.title, now: slot.start <= ms,
                link: slot.taskId.map { AppLink.task(id: $0).url } ?? AppLink.dayPlan.url
            )
        }
        return Array((allDay + timed).prefix(limit))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(entry.date, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated))
                .font(.headline)
            if let error = entry.error {
                Text(error).font(.caption).foregroundStyle(.secondary)
            } else if rows.isEmpty {
                Text("Nothing more planned today.").font(.caption).foregroundStyle(.secondary)
            }
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                Link(destination: row.link) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(row.time)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(row.now ? Color.accentColor : .secondary)
                            .fixedSize()
                        Text(row.title).lineLimit(1)
                    }
                }
                .font(.subheadline)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// `9:00` in the phone's locale.
private func clockTime(_ ms: Int64) -> String {
    Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .omitted, time: .shortened)
}
