import Foundation
import Observation

/// The capture composer: one quick-capture line, read as it is typed, added to the project
/// it was opened in (the Inbox when none), and picked for today if asked.
@MainActor
@Observable
public final class CaptureModel {
    public var text = "" {
        didSet { preview = read(text) }
    }
    /// Pick the new task for today (the composer's Today switch).
    public var forToday = false
    /// The composer's project picker; nil files the task in the Inbox. It stays picked
    /// for the next line.
    public var project: ProjectItem?
    /// The composer's epic picker; it stays picked like the project.
    public private(set) var epic: EpicItem?
    /// The project the composer was opened in; a team one is offered beside the personal ones.
    public private(set) var startedIn: ProjectItem?
    /// The picked epic's project; nil for a loose epic.
    @ObservationIgnored private var epicHome: String?
    /// What the line will make; nil while it is empty.
    public private(set) var preview: CapturePreview?
    public private(set) var error: String?

    @ObservationIgnored private let session: Session

    public init(session: Session, forToday: Bool = false) {
        self.session = session
        self.forToday = forToday
    }

    /// Opened from a screen: its project and epic are picked, and can be changed.
    public convenience init(session: Session, place: CapturePlace, nav: NavigationModel) {
        self.init(session: session, forToday: place.today)
        project = nav.projects.first { $0.id == place.projectId }
        startedIn = project
        if let pair = nav.epics.first(where: { $0.epic.id == place.epicId }) {
            pick(epic: pair.epic, home: pair.project)
        }
    }

    /// Whether the pick is the team's: its epics are then the ones to choose from.
    public var inTeam: Bool { project?.team ?? epic?.team ?? false }

    /// The projects to choose from: the personal ones, and the team project it was opened in.
    public func projectChoices(_ nav: NavigationModel) -> [ProjectItem] {
        nav.projects(team: false) + [startedIn].compactMap { $0 }.filter(\.team)
    }

    /// Whether the picker decides the project: a project or epic typed in the line wins.
    public var pickerApplies: Bool {
        preview?.project == nil && preview?.epic == nil
    }

    /// Where the task will go: the typed project, else the picked one; nil for none.
    public var destination: String? {
        if let typed = preview?.project { return typed.known ? typed.name : nil }
        return pickerApplies ? (project?.name ?? epic?.name) : nil
    }

    /// Picks the project; an epic of another project, or of the other space, is dropped.
    public func pick(project: ProjectItem?) {
        self.project = project
        let elsewhere = epicHome != nil && epicHome != project?.id
        let otherSpace = project != nil && epic != nil && epic?.team != project?.team
        if elsewhere || otherSpace { pick(epic: nil, home: nil) }
    }

    /// Picks the epic, and its project while none is picked.
    public func pick(epic: EpicItem?, home: ProjectItem?) {
        self.epic = epic
        epicHome = epic == nil ? nil : home?.id
        if epic != nil, project == nil { project = home }
    }

    /// Something to add: a title once the markers are taken out.
    public var canAdd: Bool {
        !(preview?.title.trimmingCharacters(in: .whitespaces).isEmpty ?? true)
    }

    /// Adds the task and clears the line, ready for the next one. Its id, or nil when
    /// nothing was added (the reason is in `error`).
    @discardableResult
    public func add() -> String? {
        var id: String?
        error = failure {
            id = try session.core.captureTo(
                text: text, day: session.day, today: forToday, projectId: project?.id,
                epicId: epic?.id)
        }
        if id != nil { text = "" }
        return id
    }

    private func read(_ line: String) -> CapturePreview? {
        guard !line.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return try? session.core.previewCapture(text: line, day: session.day)
    }
}
