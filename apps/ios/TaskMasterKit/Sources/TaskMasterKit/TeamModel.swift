import Foundation
import Observation

/// The team page: the team's connection, joining with an invite link, this phone's place in
/// the team, and leaving it.
@MainActor
@Observable
public final class TeamModel {
    /// The connection the team syncs over: its server, sign-in and state.
    public let connection: SyncModel
    /// Set while the team's tasks are on this phone.
    public private(set) var membership: TeamMembership?
    /// What the pasted link offers, once looked at.
    public private(set) var offer: InviteOffer?

    @ObservationIgnored private var link = ""
    @ObservationIgnored private let session: Session
    @ObservationIgnored private var observations: [Session.Observation] = []

    public init(session: Session) {
        self.session = session
        connection = SyncModel(session: session, space: .team)
        reload()
        observations = [
            session.onDataChanged { [weak self] in self?.reload() },
            session.onSyncChanged { [weak self] _, _ in self?.reload() },
        ]
    }

    private func reload() {
        let now = try? session.core.teamMembership()
        if membership != now { membership = now }
    }

    /// The team's name, as far as it is known.
    public var name: String? {
        membership?.team ?? connection.status.teamName ?? connection.status.serverTeam
    }

    /// Reads what a link offers, without using it.
    public func look(_ link: String) async {
        let core = session.core
        self.link = link
        offer = await connection.ask { try core.previewInvite(link: link) }
    }

    public func forgetOffer() { offer = nil }

    /// Joins with the link looked at. One's own tasks stay as they are.
    public func join(as deviceName: String) async {
        let (core, link) = (session.core, link)
        await connection.run { try core.joinTeam(link: link, deviceName: deviceName) }
        if connection.status.joined { offer = nil }
        reload()
    }

    /// Leaves the team, on every device of this person.
    public func leave() async {
        let core = session.core
        await connection.run { try core.leaveTeam() }
        reload()
    }
}

/// Both connections, for the screens that show how sync is doing.
@MainActor
@Observable
public final class SyncHub {
    /// One's own tasks.
    public let own: SyncModel
    public let team: TeamModel
    @ObservationIgnored private let session: Session

    public init(session: Session) {
        self.session = session
        own = SyncModel(session: session)
        team = TeamModel(session: session)
    }

    /// Both at a glance: the one that needs looking at most.
    public var health: SyncHealth {
        syncHealth(own: own.status, team: team.connection.status)
    }

    /// Asks each server what it needs when that is not known yet (after a restart).
    public func refresh() async {
        async let own: Void = own.refresh()
        async let team: Void = team.connection.refresh()
        _ = await (own, team)
    }

    /// Syncs both (pull to refresh).
    public func syncAll() async { await session.syncAll() }

    /// One's own tasks sync with the team's server too.
    public var sameServer: Bool {
        own.status.configured && own.status.url == team.connection.status.url
    }
}
