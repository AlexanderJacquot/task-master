import Foundation
import Observation

/// One of the phone's two connections (ADR 055), as its page shows it: the server account
/// and what the last round did. Every step that talks to the server runs off the main actor.
@MainActor
@Observable
public final class SyncModel {
    public private(set) var status: SyncStatus
    /// A step is waiting on the server.
    public private(set) var busy = false
    public private(set) var error: String?

    /// What it syncs: one's own tasks, or the team's.
    @ObservationIgnored public let space: SyncSpace
    @ObservationIgnored private let session: Session
    @ObservationIgnored private var observation: Session.Observation?

    public init(session: Session, space: SyncSpace = .personal) {
        self.session = session
        self.space = space
        self.status = session.core.syncStatus(space: space)
        observation = session.onSyncChanged { [weak self] changed, status in
            if changed == space { self?.status = status }
        }
    }

    /// What the page should offer next.
    public var step: SyncStep { status.step }

    /// What went wrong, in this page's last step or the last round.
    public var problem: String? { error ?? status.lastError }

    /// Asks the server what it needs when that is not known yet (after a restart).
    public func refresh() async {
        let (core, space) = (session.core, space)
        status = await Task.detached { core.syncRefresh(space: space) }.value
    }

    public func connect(_ address: String) async {
        let (core, space) = (session.core, space)
        await run { try core.syncConnect(space: space, url: address) }
    }

    public func setToken(_ token: String) async {
        let (core, space) = (session.core, space)
        await run { try core.syncSetToken(space: space, token: token) }
    }

    /// The redirect the identity provider sends the sign-in back to. Registered with it
    /// for the phone (docs/ios-plan.md 4.1).
    public nonisolated static let signInRedirect = "taskmaster://oidc/callback"

    /// Signs in with the server's identity provider. `present` shows the provider's page
    /// in the system sign-in sheet and returns the URL it came back with.
    public func signIn(present: @escaping @MainActor (URL) async throws -> URL) async {
        let (core, space) = (session.core, space)
        busy = true
        defer { busy = false }
        do {
            let flow = try await Task.detached {
                try core.signIn(space: space, redirect: SyncModel.signInRedirect)
            }.value
            guard let page = URL(string: flow.page()) else {
                error = "the provider's sign-in address is invalid"
                return
            }
            let back = try await present(page)
            status = try await Task.detached { try flow.finish(redirectUrl: back.absoluteString) }.value
            error = nil
        } catch {
            self.error = describe(error)
        }
    }

    /// What to tell the user when the database versions differ, else nil. With two servers it
    /// matters which.
    public var updateMessage: String? {
        switch status.update {
        case .app: "\(status.url) runs a newer version. Update the app to sync; your changes stay on this phone meanwhile."
        case .server: "This app is newer than \(status.url). That server needs an update to sync again."
        case nil: nil
        }
    }

    /// Starts syncing one's own tasks.
    public func join(_ mode: JoinMode) async {
        let core = session.core
        await run { try core.syncJoin(mode: mode) }
    }

    /// Syncs this space and returns when done.
    public func syncNow() async {
        let (core, space) = (session.core, space)
        await run { core.syncNow(space: space) }
    }

    public func disconnect() async {
        let (core, space) = (session.core, space)
        await run { try core.syncDisconnect(space: space) }
    }

    /// Runs a step that ends with this connection's new status.
    func run(_ step: @escaping @Sendable () throws -> SyncStatus) async {
        if let next = await ask(step) { status = next }
    }

    /// Runs a step off the main actor; nil, and `error` says why, when it fails.
    func ask<Answer: Sendable>(_ step: @escaping @Sendable () throws -> Answer) async -> Answer? {
        busy = true
        defer { busy = false }
        do {
            let answer = try await Task.detached(operation: step).value
            error = nil
            return answer
        } catch {
            self.error = describe(error)
            return nil
        }
    }
}
