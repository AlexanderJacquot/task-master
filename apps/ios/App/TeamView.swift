import SwiftUI
import TaskMasterKit

/// Settings → Team (ADR 048, ADR 055): joining a team, the connection its projects sync
/// over, and leaving it. One's own tasks are not concerned: they sync, or not, in Settings →
/// Sync. People, roles and invites are managed on the desktop.
struct TeamPage: View {
    let team: TeamModel
    @State private var confirmingLeave = false
    private var connection: SyncModel { team.connection }

    var body: some View {
        Form {
            OutcomeSections(connection: connection)
            if let me = team.membership {
                place(me)
            }
            switch connection.step {
            case .address:
                if let offer = team.offer {
                    OfferSection(team: team, offer: offer)
                } else {
                    InviteSection(team: team)
                    AddressSection(
                        connection: connection, title: "Or the team's server",
                        footer: "With the address you also need a token, or an account to sign in with, from whoever runs the server.")
                }
            case .asking:
                ServerSection(connection: connection)
            case .token:
                TokenSection(
                    connection: connection,
                    footer: "Whoever runs the server makes one for you. With an invite link you need none: use another server, then paste the link.")
                ServerSection(connection: connection)
            case .signIn:
                SignInSection(connection: connection)
                ServerSection(connection: connection)
            case .notOnTeam:
                Section {
                    Text("This phone is connected to \(connection.status.url), but you are not on its team\(teamName): you left it or were removed.")
                    Button("Disconnect from it") { Task { await connection.disconnect() } }
                        .disabled(connection.busy)
                } footer: {
                    Text("To join again, disconnect, then paste a new invite link.")
                }
            case .start, .syncing:
                StateSection(connection: connection)
                ServerSection(
                    connection: connection,
                    footer: "Disconnecting stops this phone only: you stay on the team. The team's projects go from this phone, your own tasks stay.")
            }
            if let me = team.membership {
                leaving(me)
            }
        }
        .navigationTitle("Team")
        .connectionTitle(busy: connection.busy)
        .task { await connection.refresh() }
    }

    private var teamName: String { team.name.map { ", \($0)" } ?? "" }

    private func place(_ me: TeamMembership) -> some View {
        Section {
            LabeledContent("Team", value: me.team)
            LabeledContent("You are", value: me.member)
            LabeledContent("Role", value: me.role.label)
        } footer: {
            Text("\(me.role.hint) People, roles and invites are managed on the desktop, in Settings → Team.")
        }
    }

    private func leaving(_ me: TeamMembership) -> some View {
        Section {
            if !me.onlyAdmin {
                Button("Leave the team", role: .destructive) { confirmingLeave = true }
                    .disabled(connection.busy)
                    .accessibilityIdentifier("leaveTeam")
                    .confirmationDialog(
                        "Leave \(me.team)?", isPresented: $confirmingLeave, titleVisibility: .visible
                    ) {
                        Button("Leave the team", role: .destructive) { Task { await team.leave() } }
                        Button("Stay", role: .cancel) {}
                    } message: {
                        Text(
                            me.ownTasksThere
                                ? "Your own tasks sync with this server too, and will no longer. They stay on this phone; you can connect to a server of your own in Settings → Sync."
                                : "You leave it on all your devices, and coming back needs a new invite. Your own tasks stay on this phone.")
                    }
            }
        } footer: {
            Text(
                me.onlyAdmin
                    ? "You are the team's only admin: to leave, make someone else an admin first, on the desktop."
                    : "Leaving takes you off the team on all your devices.")
        }
    }
}

/// Not on a team: paste the link someone on it sent.
private struct InviteSection: View {
    let team: TeamModel
    @State private var link = ""

    var body: some View {
        Section {
            TextField("https://tasks.example.org/join/#tmi_…", text: $link)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .accessibilityIdentifier("inviteLink")
            Button("Continue") { Task { await team.look(link) } }
                .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || team.connection.busy)
        } header: {
            Text("Invite link")
        } footer: {
            Text("Share projects and notes with the people you work with. Someone on the team sends you a link: paste it here. Your own tasks are not part of it.")
        }
    }
}

/// What the link offers, and joining.
private struct OfferSection: View {
    let team: TeamModel
    let offer: InviteOffer
    @State private var deviceName: String

    init(team: TeamModel, offer: InviteOffer) {
        self.team = team
        self.offer = offer
        _deviceName = State(initialValue: offer.deviceName)
    }

    var body: some View {
        Section {
            Text(what).accessibilityIdentifier("inviteOffer")
            LabeledContent("Role", value: offer.role.label)
            LabeledContent("Server", value: offer.server)
            LabeledContent("This phone") {
                TextField("Name", text: $deviceName).multilineTextAlignment(.trailing)
            }
            Button("Join") { Task { await team.join(as: deviceName) } }
                .fontWeight(.semibold)
                .disabled(team.connection.busy)
            Button("Cancel", role: .cancel) { team.forgetOffer() }
                .disabled(team.connection.busy)
        } header: {
            Text("Join the team")
        } footer: {
            Text("\(offer.role.hint) The link works until \(expires). Your own tasks stay as they are: none of them go to the team or its server.")
        }
    }

    private var what: String {
        if offer.forDevice { return "Adds this phone to \(offer.name)'s devices in the team \(offer.team)." }
        if let by = offer.invitedBy { return "\(by) invites you to \(offer.team) as \(offer.name)." }
        return "You are invited to \(offer.team) as \(offer.name)."
    }

    private var expires: String {
        Session.date(offer.expiresAt).formatted(date: .abbreviated, time: .shortened)
    }
}

extension TeamRole {
    var label: String {
        switch self {
        case .admin: "Admin"
        case .member: "Member"
        case .viewer: "Viewer"
        }
    }

    var hint: String {
        switch self {
        case .admin: "Admins edit everything, invite people and change roles."
        case .member: "Members edit everything of the team."
        case .viewer: "Viewers read everything and comment."
        }
    }
}
