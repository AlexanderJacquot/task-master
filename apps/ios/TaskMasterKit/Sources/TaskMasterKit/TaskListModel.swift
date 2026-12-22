import Foundation
import Observation

/// One list of tasks (Inbox, Today, a project...): its rows, and the edits a row offers.
@MainActor
@Observable
public final class TaskListModel {
    public private(set) var rows: [ListRow] = []
    /// The last failure, in words to show; cleared by the next success.
    public private(set) var error: String?
    public var scope: Scope {
        didSet { reload() }
    }

    /// Leave out done and cancelled tasks (a project's or tag's list, unless asked).
    public var hidesClosed: Bool {
        didSet { if hidesClosed != oldValue { reload() } }
    }
    /// How many completed tasks are left out.
    public private(set) var hiddenCount = 0

    /// Whether undo and redo have something to do, as of the last change.
    public private(set) var undoState = UndoState(canUndo: false, canRedo: false)

    /// Where the phone keeps whether lists show completed tasks: off until asked for.
    public static let showClosedKey = "list.showClosed"

    @ObservationIgnored private let session: Session
    @ObservationIgnored private var observation: Session.Observation?

    public init(session: Session, scope: Scope, hidesClosed: Bool = false) {
        self.session = session
        self.scope = scope
        self.hidesClosed = hidesClosed
        reload()
        observation = session.onDataChanged { [weak self] in self?.reload() }
    }

    /// The tasks among the rows, in order.
    public var tasks: [TaskRow] {
        rows.compactMap { row in
            if case .task(let task) = row { task } else { nil }
        }
    }

    /// A heading and the tasks under it.
    public struct Section: Identifiable, Equatable, Sendable {
        /// The group's key (a status id here).
        public let id: String
        public let label: String
        public let color: String?
        public var tasks: [TaskRow]
    }

    /// The rows as sections, for a sectioned list. Tasks before any heading (there are
    /// none today) go under an unnamed one.
    public var sections: [Section] {
        var out: [Section] = []
        for row in rows {
            switch row {
            case .group(let key, let label, let color, _):
                out.append(Section(id: key, label: label, color: color, tasks: []))
            case .task(let task):
                if out.isEmpty {
                    out.append(Section(id: "", label: "", color: nil, tasks: []))
                }
                out[out.count - 1].tasks.append(task)
            }
        }
        return out
    }

    public func reload() {
        undoState = session.core.undoState()
        attempt {
            if hidesClosed {
                let open = try session.core.listOpen(scope: scope, day: session.day)
                rows = open.rows
                hiddenCount = Int(open.closed)
            } else {
                rows = try session.core.list(scope: scope, day: session.day)
                hiddenCount = 0
            }
        }
    }

    /// Adds a task from a quick-capture line. False when nothing was added.
    @discardableResult
    public func add(_ text: String) -> Bool {
        attempt {
            _ = try session.core.capture(text: text, day: session.day)
            reload()
        }
    }

    /// Marks an open task done, or reopens a closed one.
    public func toggle(_ task: TaskRow) {
        let closed = task.stage == .done || task.stage == .cancelled
        attempt {
            try session.core.setDone(taskId: task.id, done: !closed)
            reload()
        }
    }

    /// Picks a task for today, or takes it off (a swipe on a row).
    public func setToday(_ task: TaskRow, _ on: Bool) {
        attempt {
            try session.core.editTask(taskId: task.id, edits: [.today(on: on)], day: session.day)
            reload()
        }
    }

    /// Files a task in a project (out of the Inbox), dropping an epic of another project.
    public func setProject(_ task: TaskRow, _ projectId: String?) {
        var edits: [TaskEdit] = [.project(id: projectId)]
        if task.epicId != nil { edits.append(.epic(id: nil)) }
        attempt {
            try session.core.editTask(taskId: task.id, edits: edits, day: session.day)
            reload()
        }
    }

    /// Takes back the last edit made on this phone.
    public func undo() {
        attempt {
            _ = try session.core.undo()
            reload()
        }
    }

    /// Makes again the last edit undone.
    public func redo() {
        attempt {
            _ = try session.core.redo()
            reload()
        }
    }

    /// Moves a task within its section to `index` (as `List.onMove` reports it).
    public func move(_ task: TaskRow, to index: Int, in section: Section) {
        let placement = placement(of: task.id, at: index, in: section.tasks.map(\.id))
        attempt {
            try session.core.moveTask(taskId: task.id, placement: placement)
            reload()
        }
    }

    public func delete(_ task: TaskRow) {
        attempt {
            try session.core.deleteTask(taskId: task.id)
            reload()
        }
    }

    @discardableResult
    private func attempt(_ body: () throws -> Void) -> Bool {
        do {
            try body()
            error = nil
            return true
        } catch {
            self.error = describe(error)
            return false
        }
    }
}
