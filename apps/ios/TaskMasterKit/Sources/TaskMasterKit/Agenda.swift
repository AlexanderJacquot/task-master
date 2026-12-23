import Foundation

/// What the Calendar widget can show. The raw values are saved in widget settings on both
/// phones (Android's `CalendarSpan`): add, never rename.
public enum CalendarSpan: String, Sendable, CaseIterable {
    case day
    case threeDays = "three_days"
    case month

    /// The days it shows around `now`: today, today and the next two, or the whole weeks
    /// (Monday first, as everywhere in the app) of this month.
    public func days(at now: Date, in zone: TimeZone = .current) -> [DaySpan] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        calendar.firstWeekday = 2
        let today = calendar.startOfDay(for: now)
        let first: Date
        let after: Date
        switch self {
        case .day, .threeDays:
            first = today
            after = calendar.date(byAdding: .day, value: self == .day ? 1 : 3, to: today) ?? today
        case .month:
            guard let month = calendar.dateInterval(of: .month, for: today),
                let lastDay = calendar.date(byAdding: .day, value: -1, to: month.end),
                let firstWeek = calendar.dateInterval(of: .weekOfYear, for: month.start),
                let lastWeek = calendar.dateInterval(of: .weekOfYear, for: lastDay)
            else { return [] }
            first = firstWeek.start
            after = lastWeek.end
        }
        var days: [DaySpan] = []
        var start = first
        while start < after {
            // The next day's own start: a day is 23 or 25 hours where the clocks change.
            guard let next = calendar.date(byAdding: .day, value: 1, to: start).map(calendar.startOfDay) else { break }
            let parts = calendar.dateComponents([.year, .month, .day], from: start)
            let date = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
            days.append(DaySpan(date: date, startAt: Session.ms(start), endAt: Session.ms(next)))
            start = next
        }
        return days
    }
}

/// What the Calendar widget keeps of a day (the same rules as Android's `Agenda`).
public enum Agenda {
    /// What is still ahead at `now` (Unix ms): not over, and not done, missed or cancelled.
    public static func ahead(_ items: [AgendaItem], now: Int64) -> [AgendaItem] {
        items.filter { !$0.closed && ($0.endAt ?? .max) > now }
    }

    /// What a month shows on a day: all of it, except what began on an earlier day and has
    /// a time (it is on that day).
    public static func inMonth(_ items: [AgendaItem]) -> [AgendaItem] {
        items.filter { !($0.continues && $0.startAt != nil) }
    }

    /// For something with a time that began on an earlier day: when it ends, if that is on
    /// this day (`dayEnd` is the next midnight). Its start would read as this day's.
    public static func until(_ item: AgendaItem, dayEnd: Int64) -> Int64? {
        guard item.continues, item.startAt != nil, let end = item.endAt, end < dayEnd else { return nil }
        return end
    }

    /// Every start and end after `now` and before `until`, in order: when what is on now
    /// changes.
    public static func changes(_ items: [AgendaItem], after now: Int64, until: Int64) -> [Int64] {
        Array(Set(items.flatMap { [$0.startAt, $0.endAt].compactMap { $0 } }.filter { $0 > now && $0 < until })).sorted()
    }

    /// How many of `count` things to draw in `room` rows, and how many the last row then
    /// counts as "+N" (0: they all fit).
    public static func fit(_ count: Int, room: Int) -> (shown: Int, more: Int) {
        guard count > room else { return (count, 0) }
        let shown = max(room - 1, 0)
        return (shown, count - shown)
    }
}
