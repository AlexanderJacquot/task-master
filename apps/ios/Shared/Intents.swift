import AppIntents
import Foundation
import TaskMasterKit
import WidgetKit

// Shortcuts, Siri, the Action button and widget buttons (docs/ios-plan.md P5). Compiled
// into the app and the widget extension: an intent runs in whichever process asks for it,
// over that process's one core (`SharedStore`), and the app picks up the write when it
// comes back. Intent type names, the entity id and the phrases are a public contract for
// saved shortcuts: add, do not rename.

enum IntentStore {
    static func core() throws -> Core { try SharedStore.core(deviceName: "Task Master") }
    static var day: Day { Session.day(at: Date(), in: .current) }
}

/// A task, as Shortcuts and widgets refer to it. Its id is the task's UUIDv7, stable
/// across launches and devices.
struct TaskEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Task"
    static let defaultQuery = TaskQuery()

    let id: String
    @Property(title: "Title")
    var title: String

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct TaskQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [TaskEntity] {
        let core = try IntentStore.core()
        return identifiers.compactMap { id in
            (try? core.task(id: id, day: IntentStore.day)).map { TaskEntity(id: id, title: $0.row.title) }
        }
    }

    /// Today's open tasks: what one most likely wants to complete.
    func suggestedEntities() async throws -> [TaskEntity] {
        try IntentStore.core().list(scope: .today, day: IntentStore.day).compactMap { row in
            guard case .task(let task) = row, !task.stage.isClosed else { return nil }
            return TaskEntity(id: task.id, title: task.title)
        }
    }

    func entities(matching string: String) async throws -> [TaskEntity] {
        try IntentStore.core().search(text: string, day: IntentStore.day)
            .filter { !$0.stage.isClosed }
            .map { TaskEntity(id: $0.id, title: $0.title) }
    }
}

/// Adds a task to the Inbox from one line, read like the capture field
/// (`Buy milk ^tomorrow !high #errand`).
struct AddTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Task"
    static let description = IntentDescription(
        "Adds a task to the Inbox. Understands ^date, !priority, #tag and @project.")
    static var supportedModes: IntentModes { .background }

    @Parameter(title: "Task", requestValueDialog: "What needs doing?")
    var text: String

    init() {}

    init(text: String) { self.text = text }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        _ = try IntentStore.core().capture(text: text, day: IntentStore.day)
        WidgetCenter.shared.reloadAllTimelines()
        return .result(dialog: "Added to the Inbox.")
    }
}

/// Marks a task done (also the widget's checkbox).
struct CompleteTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Complete Task"
    static var supportedModes: IntentModes { .background }

    @Parameter(title: "Task")
    var task: TaskEntity

    init() {}

    init(task: TaskEntity) { self.task = task }

    func perform() async throws -> some IntentResult {
        try IntentStore.core().setDone(taskId: task.id, done: true)
        // The same task can be in several widgets (Today and a list): redraw them all.
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

/// Opens the app on today's list.
struct ShowTodayIntent: AppIntent {
    static let title: LocalizedStringResource = "Show Today"

    func perform() async throws -> some IntentResult & OpensIntent {
        .result(opensIntent: OpenURLIntent(AppLink.today.url))
    }
}

/// A list, as the Tasks widget's settings pick it. Its id is the list key both phones
/// share (`Scope(listKey:)`): `inbox`, `project:<id>`, `tag:<id>`, `view:<id>`, …
struct ListEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "List"
    static let defaultQuery = ListQuery()
    static let inbox = ListEntity(id: "inbox", name: "Inbox")

    let id: String
    @Property(title: "Name")
    var name: String

    init(id: String, name: String) {
        self.id = id
        self.name = name
    }

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct ListQuery: EntityQuery {
    /// Every list in Browse's order: Inbox, Today, All tasks, projects, tags, saved views.
    static func all() throws -> [ListEntity] {
        let nav = try IntentStore.core().navigation(day: IntentStore.day)
        return [ListEntity.inbox, ListEntity(id: "today", name: "Today"), ListEntity(id: "all", name: "All tasks")]
            + nav.projects.map { ListEntity(id: Scope.project(id: $0.id).listKey, name: $0.name) }
            + nav.tags.map { ListEntity(id: Scope.tag(id: $0.id).listKey, name: "#\($0.name)") }
            + nav.views.map { ListEntity(id: Scope.view(id: $0.id).listKey, name: $0.name) }
    }

    func entities(for identifiers: [String]) async throws -> [ListEntity] {
        let all = try Self.all()
        return identifiers.compactMap { id in all.first { $0.id == id } }
    }

    func suggestedEntities() async throws -> [ListEntity] { try Self.all() }

    func defaultResult() async -> ListEntity? { .inbox }
}

/// The Tasks widget's settings: which list it shows.
struct TaskListConfiguration: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Tasks"
    static let description = IntentDescription("The open tasks of a list.")

    @Parameter(title: "List")
    var list: ListEntity?

    init() {}

    init(list: ListEntity) { self.list = list }
}

/// What the Calendar widget shows. The raw values are `CalendarSpan`'s.
enum CalendarSpanOption: String, AppEnum {
    case day
    case threeDays = "three_days"
    case month

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Calendar view"
    static let caseDisplayRepresentations: [CalendarSpanOption: DisplayRepresentation] = [
        .day: "Day", .threeDays: "3 days", .month: "Month",
    ]

    var span: CalendarSpan { CalendarSpan(rawValue: rawValue) ?? .day }
}

/// The Calendar widget's settings: how much of the calendar it shows.
struct CalendarConfiguration: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Calendar"
    static let description = IntentDescription("A day, three days or the month.")

    @Parameter(title: "Show", default: .day)
    var view: CalendarSpanOption
}
