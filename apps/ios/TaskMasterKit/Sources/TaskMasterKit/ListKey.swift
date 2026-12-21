import Foundation

/// How a widget, a shortcut or a link names a list, the same on both phones
/// (docs/phone-features.md): `inbox`, `today`, `all`, `project:<id>`, `epic:<id>`,
/// `tag:<id>`, `view:<id>`. Saved in widget configurations: add kinds, never rename one.
extension Scope {
    public init?(listKey key: String) {
        let parts = key.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
        let kind = parts.first.map(String.init) ?? ""
        let id = parts.count > 1 ? String(parts[1]) : ""
        switch (kind, id.isEmpty) {
        case ("inbox", true): self = .inbox
        case ("today", true): self = .today
        case ("all", true): self = .all
        case ("project", false): self = .project(id: id)
        case ("epic", false): self = .epic(id: id)
        case ("tag", false): self = .tag(id: id)
        case ("view", false): self = .view(id: id)
        default: return nil
        }
    }

    public var listKey: String {
        switch self {
        case .inbox: "inbox"
        case .today: "today"
        case .all: "all"
        case .project(let id): "project:\(id)"
        case .epic(let id): "epic:\(id)"
        case .tag(let id): "tag:\(id)"
        case .view(let id): "view:\(id)"
        }
    }
}

/// One thing on the day's plan: a time block (with its task) or a timed calendar event.
/// The Calendar widget shows these.
public struct AgendaSlot: Equatable, Sendable {
    public let title: String
    /// Unix ms.
    public let start: Int64
    public let end: Int64
    public let taskId: String?

    public init(title: String, start: Int64, end: Int64, taskId: String? = nil) {
        self.title = title
        self.start = start
        self.end = end
        self.taskId = taskId
    }
}

public enum Agenda {
    /// The day's blocks and timed events, by start. All-day events are not slots.
    public static func slots(blocks: [BlockItem], events: [EventItem]) -> [AgendaSlot] {
        (blocks.map { AgendaSlot(title: $0.title, start: $0.startAt, end: $0.endAt, taskId: $0.taskId) }
            + events.compactMap { event in
                guard let start = event.startAt, let end = event.endAt else { return nil }
                return AgendaSlot(title: event.title, start: start, end: end)
            })
            .sorted { $0.start < $1.start }
    }

    /// What has not ended yet at `now` (Unix ms), by start.
    public static func ahead(_ slots: [AgendaSlot], now: Int64) -> [AgendaSlot] {
        slots.filter { $0.end > now }.sorted { $0.start < $1.start }
    }

    /// Every start and end after `now`, in order: when what is on now changes.
    public static func changes(_ slots: [AgendaSlot], after now: Int64) -> [Int64] {
        Array(Set(slots.flatMap { [$0.start, $0.end] }.filter { $0 > now })).sorted()
    }
}
