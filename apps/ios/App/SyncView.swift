import AuthenticationServices
import SwiftUI
import TaskMasterKit

/// The two pages of the phone's connections (ADR 055): where one's own tasks sync, and the
/// team. Pushed from Settings; the sync button opens the first in a sheet.
enum ConnectionPage: Hashable {
    case sync
    case team
}

extension View {
    func connectionPages(_ sync: SyncHub) -> some View {
        navigationDestination(for: ConnectionPage.self) { page in
            switch page {
            case .sync: SyncPage(sync: sync)
            case .team: TeamPage(team: sync.team)
            }
        }
    }
}

/// The sync page in a sheet of its own.
struct SyncView: View {
    let sync: SyncHub
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SyncPage(sync: sync)
                .connectionPages(sync)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
    }
}

/// Connects one's own tasks to a task-master server, step by step, then shows how sync is
/// doing. The team is a row here, since the sync button stands for both.
struct SyncPage: View {
    let sync: SyncHub
    private var own: SyncModel { sync.own }
    private var team: SyncModel { sync.team.connection }

    var body: some View {
        Form {
            // First: a page that syncs is longer than the screen.
            OutcomeSections(connection: own)
            switch own.step {
            case .address:
                AddressSection(
                    connection: own, title: "Server",
                    footer: "The address of your task-master server. Your tasks stay on this phone and sync in the background.")
                if team.status.joined { useTeamServer }
            case .asking:
                ServerSection(connection: own)
            case .token:
                ServerSection(connection: own)
                TokenSection(
                    connection: own,
                    footer: own.status.serverTeam == nil
                        ? "Make one on the server: task-master-server token add <name>"
                        : "Whoever runs the server makes one for you.")
            case .signIn:
                ServerSection(connection: own)
                SignInSection(connection: own)
            case .start:
                ServerSection(connection: own)
                start
            case .syncing, .notOnTeam:
                ServerSection(connection: own, footer: movingHome)
                StateSection(connection: own)
            }
            teamSection
        }
        .navigationTitle("Sync")
        .connectionTitle(busy: own.busy)
        .task { await own.refresh() }
    }

    private var start: some View {
        Section {
            Button("Merge with this phone's tasks") { Task { await own.join(.merge) } }
            Button("Replace this phone's tasks", role: .destructive) {
                Task { await own.join(.replace) }
            }
        } header: {
            Text("Start syncing")
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                if let name = own.status.teamName {
                    Text("This is the server of \(name). Your own tasks go in a space there that the team does not see, but whoever runs the server can read them.")
                }
                Text(
                    own.status.serverEmpty == true
                        ? "The server has none of your tasks yet: this phone's will be uploaded."
                        : "Merge keeps both. Replace backs up this phone's tasks, then takes the server's.")
            }
        }
        .disabled(own.busy)
    }

    /// With no server of one's own: the team's can do, for those who want that.
    private var useTeamServer: some View {
        Section {
            Button("Use your team's server") {
                Task { await own.connect(team.status.url) }
            }
            .disabled(own.busy)
            .accessibilityIdentifier("useTeamServer")
        } footer: {
            Text("Your own tasks sync with no server: they are only on this phone. Your team's server can keep them, in a space the team does not see, but whoever runs it can read them.")
        }
    }

    private var movingHome: String? {
        guard sync.sameServer else { return nil }
        return "This is your team's server: whoever runs it can read your tasks. To move them to a server of your own, disconnect here, connect to yours and merge, on each of your devices. You stay on the team."
    }

    @ViewBuilder
    private var teamSection: some View {
        Section {
            NavigationLink(value: ConnectionPage.team) {
                LabeledContent("Team", value: sync.team.summary)
            }
            .accessibilityIdentifier("syncTeam")
            // This server runs a team this person is on, which the phone does not show yet.
            if own.status.joined, !team.status.configured, let name = own.status.teamName {
                Button("Open \(name) here") { Task { await team.connect(own.status.url) } }
                    .disabled(team.busy)
            }
        } footer: {
            if let error = team.error, !team.status.configured {
                Text(error).foregroundStyle(.red)
            } else {
                Text("The team's projects sync apart from your own tasks, with the team's server.")
            }
        }
    }
}

// MARK: - What both pages show of their connection

struct AddressSection: View {
    let connection: SyncModel
    let title: String
    let footer: String
    @State private var address = ""

    var body: some View {
        Section {
            TextField("tasks.example.org", text: $address)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .accessibilityIdentifier("serverAddress")
            Button("Connect") { Task { await connection.connect(address) } }
                .disabled(address.isEmpty || connection.busy)
        } header: {
            Text(title)
        } footer: {
            Text(footer)
        }
    }
}

struct TokenSection: View {
    let connection: SyncModel
    let footer: String
    @State private var token = ""

    var body: some View {
        Section {
            SecureField("Token", text: $token)
                .accessibilityIdentifier("serverToken")
            Button("Save token") {
                Task {
                    await connection.setToken(token)
                    token = ""
                }
            }
            .disabled(token.isEmpty || connection.busy)
        } footer: {
            Text(footer)
        }
    }
}

struct SignInSection: View {
    let connection: SyncModel
    @Environment(\.webAuthenticationSession) private var webAuthentication

    var body: some View {
        Section {
            Button("Sign in") {
                Task {
                    await connection.signIn { page in
                        try await webAuthentication.authenticate(
                            using: page, callbackURLScheme: "taskmaster")
                    }
                }
            }
            .disabled(connection.busy)
        } footer: {
            Text("This server signs in with an identity provider. The sign-in page opens in a sheet and comes back here.")
        }
    }
}

/// The server, this phone's name there, and the way to let go of it.
struct ServerSection: View {
    let connection: SyncModel
    var footer: String?

    var body: some View {
        Section {
            LabeledContent("Address", value: connection.status.url)
            if connection.status.joined {
                LabeledContent("This phone", value: connection.status.deviceName)
            }
            Button(connection.status.joined ? "Disconnect" : "Use another server", role: .destructive) {
                Task { await connection.disconnect() }
            }
            .disabled(connection.busy)
        } header: {
            Text("Server")
        } footer: {
            if let footer { Text(footer) }
        }
    }
}

/// How the last round went.
struct StateSection: View {
    let connection: SyncModel

    var body: some View {
        Section("Status") {
            LabeledContent("State", value: connection.stateText)
            LabeledContent("Waiting to upload", value: "\(connection.status.pending)")
            if let at = connection.status.lastSyncAt {
                LabeledContent("Last sync") {
                    Text(Date(timeIntervalSince1970: Double(at) / 1000), style: .relative)
                }
            }
            if connection.status.clockWarning {
                Label("This phone's clock is more than a minute off.", systemImage: "clock.badge.exclamationmark")
            }
            Button("Sync now") { Task { await connection.syncNow() } }
                .disabled(connection.busy)
        }
    }
}

/// An update that is needed, what is worth knowing, and what went wrong.
struct OutcomeSections: View {
    let connection: SyncModel

    var body: some View {
        if let update = connection.updateMessage {
            Section {
                Label(update, systemImage: "arrow.down.app")
                    .accessibilityIdentifier("updateNeeded")
            }
        }
        if let notice = connection.status.notice {
            Section {
                Label(notice, systemImage: "info.circle")
                    .accessibilityIdentifier("syncNotice")
            }
        }
        if let error = connection.problem {
            Section {
                Label(error, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("syncError")
            }
        }
    }
}

extension View {
    /// The pages' title bar, with a spinner while the server is asked.
    func connectionTitle(busy: Bool) -> some View {
        navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if busy {
                    ToolbarItem(placement: .principal) { ProgressView() }
                }
            }
    }
}

extension SyncModel {
    var stateText: String {
        if status.syncing { return "Syncing" }
        if problem != nil { return "Last round failed" }
        return status.lastSyncAt == nil ? "Starting" : "Up to date"
    }

    /// For the row that opens the page.
    var summary: String {
        switch step {
        case .address: "Not set up"
        case .asking, .start: "Not started"
        case .token, .signIn: "Sign in"
        case .syncing: stateText
        case .notOnTeam: "Not on the team"
        }
    }
}

extension TeamModel {
    /// The team when all is well, else what is not.
    var summary: String {
        guard connection.step == .syncing, connection.problem == nil, let name else {
            return connection.summary
        }
        return name
    }
}
