import AppIntents
import SwiftUI
import TaskMasterKit
import WidgetKit

/// The calendar on the home screen: today from now on, three days, or the month, picked in
/// the widget's settings (`CalendarConfiguration`; a widget placed before there was a choice
/// shows the day). All that the desktop's calendar draws is there: events, meetings, time
/// blocks, planned tasks and due ones (`Core.agenda`).
struct CalendarWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "calendar", intent: CalendarConfiguration.self, provider: CalendarProvider()) {
            entry in
            CalendarView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(entry.today.map { AppLink.day(date: $0.date).url } ?? AppLink.dayPlan.url)
        }
        .configurationDisplayName("Calendar")
        .description("Your day, the next three days or the month: events, meetings, time blocks and tasks.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct CalendarEntry: TimelineEntry {
    let date: Date
    let span: CalendarSpan
    let spans: [DaySpan]
    let days: [AgendaDay]
    /// Why the calendar's events are not here, in a few words.
    let note: String?
    let error: String?

    var now: Int64 { Session.ms(date) }

    /// The day `date` is in.
    var today: DaySpan? { spans.first { $0.startAt <= now && now < $0.endAt } }

    /// What is left of today.
    var ahead: [AgendaItem] {
        Agenda.ahead(days.first { $0.date == today?.date }?.items ?? [], now: now)
    }

    func at(_ date: Date) -> CalendarEntry {
        CalendarEntry(date: date, span: span, spans: spans, days: days, note: note, error: error)
    }
}

struct CalendarProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> CalendarEntry {
        let now = Date()
        return CalendarEntry(
            date: now, span: .day, spans: CalendarSpan.day.days(at: now), days: [], note: nil, error: nil)
    }

    func snapshot(for configuration: CalendarConfiguration, in context: Context) async -> CalendarEntry {
        read(configuration, context)
    }

    /// One entry now and one at each start and end left today, so what is on moves on
    /// without the app; read again after midnight (the app reloads it sooner after a
    /// change). A month that does not list today stays the same all day.
    func timeline(for configuration: CalendarConfiguration, in context: Context) async -> Timeline<CalendarEntry> {
        let entry = read(configuration, context)
        guard let today = entry.today, entry.span != .month || context.family == .systemMedium else {
            return Timeline(entries: [entry], policy: afterMidnight)
        }
        let items = entry.days.first { $0.date == today.date }?.items ?? []
        let later = Agenda.changes(items, after: entry.now, until: today.endAt)
            .map { entry.at(Date(timeIntervalSince1970: Double($0) / 1000)) }
        return Timeline(entries: [entry] + later, policy: afterMidnight)
    }

    /// The phone's copy of the calendar: a widget never goes to the network for it.
    private func read(_ configuration: CalendarConfiguration, _ context: Context) -> CalendarEntry {
        // The lock screen has room for a few lines: the day.
        let span = context.family == .accessoryRectangular ? .day : configuration.view.span
        let now = Date()
        let spans = span.days(at: now)
        do {
            let core = try IntentStore.core()
            try? core.resume()
            let days = try core.agenda(days: spans, now: Session.ms(now))
            return CalendarEntry(
                date: now, span: span, spans: spans, days: days,
                note: Self.note(core.calendarInfo().availability), error: nil)
        } catch {
            return CalendarEntry(
                date: now, span: span, spans: spans, days: [], note: nil,
                error: (error as? AppError)?.message ?? "\(error)")
        }
    }

    private static func note(_ availability: CalendarAvailability) -> String? {
        switch availability {
        case .onDesktop: "Events stay on the desktop"
        case .notConnected: "No calendar connected"
        case .unsupported: "Server too old for events"
        case .unknown, .available: nil
        }
    }
}

struct CalendarView: View {
    let entry: CalendarEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let error = entry.error {
            VStack(alignment: .leading, spacing: 4) {
                Text("Calendar").font(.headline)
                Text(error).font(.caption).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            switch entry.span {
            case .day: DayList(entry: entry, rows: dayRows, note: family == .systemMedium || family == .systemLarge)
            case .threeDays: ThreeDays(entry: entry)
            case .month: MonthView(entry: entry)
            }
        }
    }

    private var dayRows: Int {
        switch family {
        case .accessoryRectangular: 2
        case .systemLarge: 12
        default: 4
        }
    }
}

// MARK: - The day

/// The date, then what is left of today, a row each.
private struct DayList: View {
    let entry: CalendarEntry
    let rows: Int
    var note = false

    var body: some View {
        let items = entry.ahead
        let fit = Agenda.fit(items.count, room: rows)
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(entry.date, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated))
                    .font(.headline)
                    .lineLimit(1)
                if note, let text = entry.note {
                    Spacer(minLength: 4)
                    Text(text).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            if items.isEmpty {
                Text("Nothing more planned today.").font(.caption).foregroundStyle(.secondary)
            }
            ForEach(items.prefix(fit.shown), id: \.key) { item in
                Link(destination: item.link(on: entry.today)) { AgendaRow(item: item, now: entry.now) }
            }
            if fit.more > 0 {
                Text("+\(fit.more) more").font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// `9:00 Standup`, behind the colour of its calendar or project; a task without a time has
/// its circle or its flag instead.
private struct AgendaRow: View {
    let item: AgendaItem
    let now: Int64

    var body: some View {
        HStack(spacing: 6) {
            Mark(item: item, height: 15).frame(width: 12)
            if let when {
                Text(when)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(isOn ? Color.accentColor : .secondary)
                    .fixedSize()
            }
            Text(item.title).font(.subheadline).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }

    private var isOn: Bool { (item.startAt ?? .max) <= now }

    private var when: String? {
        switch item.kind {
        case .due: "Due"
        case .planned: nil
        default: item.startAt.map { $0 <= now ? "Now" : clockTime($0) } ?? "All day"
        }
    }
}

/// What kind of thing it is, in its colour: a bar for what takes time, a circle for a
/// planned task, a flag for a due one.
private struct Mark: View {
    let item: AgendaItem
    let height: CGFloat

    var body: some View {
        switch item.kind {
        case .planned:
            Image(systemName: item.closed ? "checkmark.circle" : "circle")
                .font(.system(size: height * 0.7))
                .foregroundStyle(item.tint)
                .accessibilityLabel("Task")
        case .due:
            Image(systemName: "flag.fill")
                .font(.system(size: height * 0.62))
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
        default:
            Capsule().fill(item.tint).frame(width: 3, height: height)
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Three days

/// A column a day; one under the other where there is no width for columns.
private struct ThreeDays: View {
    let entry: CalendarEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if family == .systemSmall {
            // Two lines a day is what fits: the first thing, and how many more by the date.
            VStack(alignment: .leading, spacing: 10) {
                ForEach(entry.spans, id: \.date) { day in column(day, room: nil, twoLines: false) }
                Spacer(minLength: 0)
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .top, spacing: 8) {
                    ForEach(entry.spans, id: \.date) { day in
                        column(day, room: family == .systemLarge ? 9 : 6, twoLines: family == .systemLarge)
                    }
                }
                Spacer(minLength: 0)
                if family == .systemLarge, let note = entry.note {
                    Text(note).font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// `room` rows of things; nil for one, with the others counted beside the date.
    private func column(_ day: DaySpan, room: Int?, twoLines: Bool) -> some View {
        let isToday = day.date == entry.today?.date
        let items = Agenda.ahead(entry.days.first { $0.date == day.date }?.items ?? [], now: entry.now)
        let fit =
            room.map { Agenda.fit(items.count, room: $0) }
            ?? (shown: min(items.count, 1), more: max(items.count - 1, 0))
        return VStack(alignment: .leading, spacing: twoLines ? 5 : 3) {
            Link(destination: AppLink.day(date: day.date).url) {
                HStack {
                    Text(Session.date(day.startAt), format: .dateTime.weekday(.abbreviated).day())
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(isToday ? Color.accentColor : .primary)
                    if room == nil, fit.more > 0 {
                        Spacer(minLength: 0)
                        Text("+\(fit.more)").font(.caption2).foregroundStyle(.secondary)
                            .accessibilityLabel("\(fit.more) more")
                    }
                }
            }
            if items.isEmpty {
                Text(isToday ? "Nothing more" : "Nothing").font(.caption2).foregroundStyle(.secondary)
            }
            ForEach(items.prefix(fit.shown), id: \.key) { item in
                Link(destination: item.link(on: day)) { chip(item, on: day, twoLines: twoLines) }
            }
            if room != nil, fit.more > 0 {
                Text("+\(fit.more) more").font(.caption2).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    private func time(_ item: AgendaItem, on day: DaySpan) -> String? {
        guard let start = item.startAt else { return nil }
        if start <= entry.now { return "Now" }
        guard item.continues else { return clockTime(start) }
        return Agenda.until(item, dayEnd: day.endAt).map { "to \(clockTime($0))" }
    }

    private func chip(_ item: AgendaItem, on day: DaySpan, twoLines: Bool) -> some View {
        let time = time(item, on: day)
        return HStack(spacing: 4) {
            Mark(item: item, height: twoLines && time != nil ? 24 : 11).frame(width: 9)
            if twoLines, let time {
                VStack(alignment: .leading, spacing: 0) {
                    Text(time).font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
                    Text(item.title).font(.caption).lineLimit(1)
                }
            } else if let time {
                Text("\(Text(time).foregroundStyle(.secondary)) \(item.title)").font(.caption2).lineLimit(1)
            } else {
                Text(item.title).font(twoLines ? .caption : .caption2).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - The month

/// This month in whole weeks: titles in the large widget, a dot for each thing in the
/// others; the medium one lists what is left of today beside it.
private struct MonthView: View {
    let entry: CalendarEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if family == .systemMedium {
            HStack(alignment: .top, spacing: 14) {
                grid(titles: 0)
                DayList(entry: entry, rows: 4)
            }
        } else {
            grid(titles: family == .systemLarge ? (weeks.count > 5 ? 3 : 4) : 0)
        }
    }

    private var weeks: [[DaySpan]] {
        stride(from: 0, to: entry.spans.count, by: 7).map { Array(entry.spans[$0..<min($0 + 7, entry.spans.count)]) }
    }

    private func grid(titles: Int) -> some View {
        let month = entry.today.map { $0.date.prefix(7) } ?? ""
        let items = Dictionary(entry.days.map { ($0.date, Agenda.inMonth($0.items)) }, uniquingKeysWith: { a, _ in a })
        return VStack(alignment: .leading, spacing: titles > 0 ? 2 : 1) {
            HStack(alignment: .firstTextBaseline) {
                Text(entry.date, format: titles > 0 ? .dateTime.month(.wide).year() : .dateTime.month(.wide))
                    .font(titles > 0 ? .headline : .caption.weight(.semibold))
                    .lineLimit(1)
                if titles > 0, let note = entry.note {
                    Spacer(minLength: 4)
                    Text(note).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            HStack(spacing: 2) {
                ForEach(weeks.first ?? [], id: \.date) { day in
                    Text(Session.date(day.startAt), format: .dateTime.weekday(.narrow))
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .accessibilityHidden(true)
                }
            }
            ForEach(weeks, id: \.first?.date) { week in
                HStack(alignment: .top, spacing: 2) {
                    ForEach(week, id: \.date) { day in
                        Link(destination: AppLink.day(date: day.date).url) {
                            MonthCell(
                                day: day, items: items[day.date] ?? [], titles: titles, tight: titles == 0 && weeks.count > 5,
                                isToday: day.date == entry.today?.date, inMonth: day.date.prefix(7) == month)
                        }
                    }
                }
                .frame(maxHeight: .infinity, alignment: .top)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct MonthCell: View {
    let day: DaySpan
    let items: [AgendaItem]
    /// Rows of titles; 0 for dots.
    let titles: Int
    /// Six weeks in a small widget: no height to spare.
    let tight: Bool
    let isToday: Bool
    let inMonth: Bool

    var body: some View {
        VStack(spacing: tight ? 0 : 1) {
            Text(Session.date(day.startAt), format: .dateTime.day())
                .font(.system(size: 10, weight: isToday ? .bold : .regular).monospacedDigit())
                .foregroundStyle(isToday ? Color.white : inMonth ? .primary : .secondary)
                .frame(minWidth: 14, minHeight: tight ? 11 : 13, maxHeight: tight ? 11 : nil)
                .background { if isToday { Capsule().fill(Color.accentColor) } }
            if titles > 0 {
                let fit = Agenda.fit(items.count, room: titles)
                ForEach(items.prefix(fit.shown), id: \.key) { item in
                    Text(item.title)
                        .font(.system(size: 8))
                        .strikethrough(item.closed)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .padding(.horizontal, 2)
                        .frame(maxWidth: .infinity, minHeight: 10, alignment: .leading)
                        .background(item.tint.opacity(item.closed ? 0.12 : 0.28), in: RoundedRectangle(cornerRadius: 2))
                }
                if fit.more > 0 {
                    Text("+\(fit.more)").font(.system(size: 8)).foregroundStyle(.secondary)
                }
            } else {
                HStack(spacing: 1.5) {
                    ForEach(items.prefix(3), id: \.key) { item in
                        Circle().fill(item.tint).frame(width: 3.5, height: 3.5)
                    }
                }
                .frame(height: 3.5)
            }
        }
        .frame(maxWidth: .infinity, alignment: .top)
        .opacity(inMonth ? 1 : 0.5)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            "\(Session.date(day.startAt).formatted(.dateTime.weekday(.wide).day().month(.wide))), \(items.count == 1 ? "1 item" : "\(items.count) items")")
    }
}

// MARK: - Shared

extension AgendaItem {
    /// Its task, else its day (the phone has no page for an event or a meeting).
    fileprivate func link(on day: DaySpan?) -> URL {
        if let taskId { return AppLink.task(id: taskId).url }
        return day.map { AppLink.day(date: $0.date).url } ?? AppLink.dayPlan.url
    }

    /// The colour of its calendar or project; a deadline without one is orange, like its flag.
    fileprivate var tint: Color {
        guard let color, color.hasPrefix("#"), color.count == 7, let value = Int(color.dropFirst(), radix: 16) else {
            return kind == .due ? .orange : .accentColor
        }
        return Color(
            red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255,
            blue: Double(value & 0xff) / 255)
    }
}

/// `9:00` in the phone's locale.
private func clockTime(_ ms: Int64) -> String {
    Session.date(ms).formatted(date: .omitted, time: .shortened)
}
