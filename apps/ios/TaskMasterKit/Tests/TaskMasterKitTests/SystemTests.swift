import Foundation
import Testing

@testable import TaskMasterKit

// What the system parts of the app rely on (docs/ios-plan.md P4–P5): links into the app,
// and the data folder shared with the extensions.

@Test func linksRoundTripAndIgnoreTheSignInCallback() throws {
    for link in [
        AppLink.task(id: "0190a8f2-7c1d-7000-8000-000000000001"), .inbox, .today, .dayPlan,
        .day(date: "2026-11-20"),
        .list(key: "project:0190a8f2-7c1d-7000-8000-000000000002", title: "Home & garden"),
    ] {
        #expect(AppLink(url: link.url) == link)
    }
    #expect(AppLink.task(id: "abc").url.absoluteString == "taskmaster://task/abc")
    #expect(AppLink(url: URL(string: "taskmaster://oidc/callback?code=x")!) == nil)
    #expect(AppLink(url: URL(string: "https://example.org/task/abc")!) == nil)
    #expect(AppLink(url: URL(string: "taskmaster://task")!) == nil)
    #expect(AppLink(url: URL(string: "taskmaster://day?date=soon")!) == .dayPlan)
    // Android writes the key percent-encoded (`project%3Ap1`): the same link.
    #expect(
        AppLink(url: URL(string: "taskmaster://list/project%3Ap1?title=Home")!)
            == .list(key: "project:p1", title: "Home"))
}

@Test func listKeysAreTheSameOnBothPhones() {
    let scopes: [Scope] = [
        .inbox, .today, .all, .project(id: "p1"), .epic(id: "e1"), .tag(id: "t1"), .view(id: "v1"),
    ]
    for scope in scopes {
        #expect(Scope(listKey: scope.listKey) == scope)
    }
    #expect(Scope.project(id: "p1").listKey == "project:p1")
    #expect(Scope(listKey: "project:") == nil)
    #expect(Scope(listKey: "folder:x") == nil)
    #expect(Scope(listKey: "") == nil)
}

private func item(
    _ title: String, _ start: Int64? = nil, _ end: Int64? = nil, closed: Bool = false, continues: Bool = false
) -> AgendaItem {
    AgendaItem(
        key: title, kind: .event, title: title, color: nil, startAt: start, endAt: end, taskId: nil,
        closed: closed, continues: continues)
}

@Test func agendaKeepsWhatIsStillOnAndWhenItChanges() {
    let trip = item("Trip", continues: true)
    let night = item("Night train", 1_000, 9_700, continues: true)
    let standup = item("Standup", 9_000, 9_500)
    let write = item("Write", 10_000, 12_000)
    let missed = item("Missed", 11_000, 13_000, closed: true)
    let day = [trip, night, standup, write, missed]
    #expect(Agenda.ahead(day, now: 9_600) == [trip, night, write])
    #expect(Agenda.ahead(day, now: 12_000) == [trip])
    #expect(Agenda.inMonth(day) == [trip, standup, write, missed])
    #expect(Agenda.changes(day, after: 9_600, until: 12_500) == [9_700, 10_000, 11_000, 12_000])
    // Ends that day, ends later, no time, and not from an earlier day.
    #expect(Agenda.until(night, dayEnd: 20_000) == 9_700)
    #expect(Agenda.until(night, dayEnd: 9_700) == nil)
    #expect(Agenda.until(trip, dayEnd: 20_000) == nil)
    #expect(Agenda.until(write, dayEnd: 20_000) == nil)
    #expect(Agenda.fit(4, room: 4) == (4, 0))
    #expect(Agenda.fit(6, room: 4) == (3, 3))
    #expect(Agenda.fit(2, room: 0) == (0, 2))
}

@Test func calendarSpansCoverTheirDays() throws {
    let paris = try #require(TimeZone(identifier: "Europe/Paris"))
    let at = { (iso: String) in try #require(ISO8601DateFormatter().date(from: iso)) }
    // 23:30 UTC on the 21st is the 22nd in Paris.
    let now = try at("2026-12-21T23:30:00Z")
    #expect(CalendarSpan.day.days(at: now, in: paris).map(\.date) == ["2026-12-22"])
    #expect(CalendarSpan.threeDays.days(at: now, in: paris).map(\.date) == ["2026-12-22", "2026-12-23", "2026-12-24"])
    // Whole weeks from Monday: 30 November to 3 January.
    let month = CalendarSpan.month.days(at: now, in: paris)
    #expect(month.count == 35)
    #expect(month.first?.date == "2026-11-30")
    #expect(month.last?.date == "2027-01-03")
    // The clocks go back on 25 October 2026: that day has 25 hours, and none is lost.
    let october = CalendarSpan.month.days(at: try at("2026-10-10T10:00:00Z"), in: paris)
    let change = try #require(october.first { $0.date == "2026-10-25" })
    #expect(change.endAt - change.startAt == 25 * 3_600_000)
    #expect(zip(october, october.dropFirst()).allSatisfy { $0.endAt == $1.startAt })
    // February 2027 starts on a Monday and ends on a Sunday: four weeks.
    #expect(CalendarSpan.month.days(at: try at("2027-02-10T10:00:00Z"), in: paris).count == 28)
}

@Test func dataMovesIntoTheGroupContainerOnce() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("tm-group-\(UUID())")
    let group = root.appendingPathComponent("group")
    let legacy = root.appendingPathComponent("support")
    let old = legacy.appendingPathComponent("TaskMaster")
    try FileManager.default.createDirectory(
        at: old.appendingPathComponent("attachments"), withIntermediateDirectories: true)
    try Data("db".utf8).write(to: old.appendingPathComponent("tasks.sqlite"))
    try Data("{}".utf8).write(to: old.appendingPathComponent("account.json"))

    let dir = try SharedStore.directory(group: group, legacy: legacy)
    // Paths, not URLs: a URL to an existing folder gains a trailing slash.
    #expect(dir.path == group.appendingPathComponent("TaskMaster").path)
    #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("tasks.sqlite").path))
    #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("account.json").path))
    #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("attachments").path))
    #expect(!FileManager.default.fileExists(atPath: old.appendingPathComponent("tasks.sqlite").path))

    // A later build finds it in place and moves nothing back.
    try Data("stale".utf8).write(to: old.appendingPathComponent("tasks.sqlite"))
    _ = try SharedStore.directory(group: group, legacy: legacy)
    #expect(try String(contentsOf: dir.appendingPathComponent("tasks.sqlite"), encoding: .utf8) == "db")

    // Without the group (an unsigned build), the data stays in Application Support.
    #expect(try SharedStore.directory(group: nil, legacy: legacy).path == old.path)
}

@MainActor
@Test func aBackgroundRoundWithoutAServerJustSaves() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("tm-bg-\(UUID())")
    let session = try Session(directory: directory, deviceName: "Test phone")
    await session.refreshInBackground()
    for space in [SyncSpace.personal, .team] {
        let status = session.core.syncStatus(space: space)
        #expect(!status.joined && status.lastError == nil)
    }
}
