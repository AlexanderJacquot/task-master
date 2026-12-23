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
