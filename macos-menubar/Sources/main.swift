import AppKit
import CoreGraphics
import Darwin
import Foundation
import SwiftUI

// MARK: - Data Models (matching latest-quota.json v3)

struct CachedQuotaFile: Codable {
    let version: Int
    let fetchedAt: String
    let snapshot: QuotaSnapshot?
}

struct QuotaWindow: Codable {
    let available: Bool
    let remainingFraction: Double?
    let remainingPercent: Double?
    let resetTime: String?
    let status: String
    let note: String?
}

struct CategoryQuotaSummary: Codable, Identifiable {
    let id: String
    let name: String
    let shortLabel: String
    let fiveHour: QuotaWindow
    let weekly: QuotaWindow
}

struct PlanCreditsSummary: Codable {
    let tierName: String?
    let planName: String?
    let availablePromptCredits: Int?
    let availableFlowCredits: Int?
}

struct QuotaStats: Codable {
    let lowestRemainingPercent: Double?
}

struct QuotaSnapshot: Codable {
    let fetchedAt: String
    let source: String?
    let plan: PlanCreditsSummary
    let categories: [CategoryQuotaSummary]
    let stats: QuotaStats
}

// MARK: - Formatting & Theme Helpers

enum QuotaFormat {
    static let isoWithFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static let isoBasic: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    static let localTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()

    static let localDateTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm"
        return f
    }()

    static func parseISO(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        return isoWithFrac.date(from: iso) ?? isoBasic.date(from: iso)
    }

    static func countdown(to iso: String?, now: Date) -> String {
        guard let target = parseISO(iso) else { return "—" }
        let diff = max(0, Int(target.timeIntervalSince(now)))
        if diff == 0 { return "即将重置" }
        let days = diff / 86400
        let hours = (diff % 86400) / 3600
        let mins = (diff % 3600) / 60
        let secs = diff % 60
        if days > 0 { return "\(days)d \(hours)h \(mins)m" }
        if hours > 0 { return String(format: "%dh %02dm %02ds", hours, mins, secs) }
        if mins > 0 { return String(format: "%dm %02ds", mins, secs) }
        return "\(secs)s"
    }

    static func localTime(_ iso: String?) -> String {
        guard let date = parseISO(iso) else { return "" }
        if Calendar.current.isDateInToday(date) {
            return localTimeFormatter.string(from: date)
        }
        return localDateTimeFormatter.string(from: date)
    }

    static func relativeAge(from iso: String?, now: Date) -> String {
        guard let date = parseISO(iso) else { return "尚未同步" }
        let diff = max(0, Int(now.timeIntervalSince(date)))
        if diff < 5 { return "刚刚同步" }
        if diff < 60 { return "\(diff)秒前" }
        let mins = diff / 60
        if mins < 60 { return "\(mins)分钟前" }
        let hours = mins / 60
        return "\(hours)小时前"
    }

    static func percentString(_ pct: Double?) -> String {
        guard let pct else { return "--%" }
        return String(format: "%.1f%%", pct)
    }

    static func shortPercent(_ pct: Double?) -> String {
        guard let pct else { return "--" }
        return String(format: "%.0f%%", pct.rounded())
    }

    static func statusColor(_ status: String) -> Color {
        switch status {
        case "healthy":
            return Color(red: 0.16, green: 0.78, blue: 0.52)
        case "moderate":
            return Color(red: 0.96, green: 0.68, blue: 0.15)
        case "low":
            return Color(red: 0.98, green: 0.45, blue: 0.16)
        case "exhausted":
            return Color(red: 0.94, green: 0.27, blue: 0.29)
        default:
            return Color.secondary
        }
    }

    static func statusGradient(_ status: String) -> LinearGradient {
        switch status {
        case "healthy":
            return LinearGradient(
                colors: [Color(red: 0.14, green: 0.74, blue: 0.66), Color(red: 0.20, green: 0.84, blue: 0.54)],
                startPoint: .leading,
                endPoint: .trailing
            )
        case "moderate":
            return LinearGradient(
                colors: [Color(red: 0.96, green: 0.58, blue: 0.12), Color(red: 0.98, green: 0.76, blue: 0.20)],
                startPoint: .leading,
                endPoint: .trailing
            )
        case "low":
            return LinearGradient(
                colors: [Color(red: 0.95, green: 0.34, blue: 0.18), Color(red: 0.99, green: 0.54, blue: 0.20)],
                startPoint: .leading,
                endPoint: .trailing
            )
        case "exhausted":
            return LinearGradient(
                colors: [Color(red: 0.86, green: 0.18, blue: 0.24), Color(red: 0.96, green: 0.32, blue: 0.34)],
                startPoint: .leading,
                endPoint: .trailing
            )
        default:
            return LinearGradient(
                colors: [Color.secondary.opacity(0.35), Color.secondary.opacity(0.25)],
                startPoint: .leading,
                endPoint: .trailing
            )
        }
    }

    static func categoryGradient(_ categoryId: String) -> LinearGradient {
        if categoryId == "gemini" {
            return LinearGradient(
                colors: [Color(red: 0.24, green: 0.54, blue: 0.98), Color(red: 0.42, green: 0.38, blue: 0.96)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
        return LinearGradient(
            colors: [Color(red: 0.88, green: 0.44, blue: 0.28), Color(red: 0.72, green: 0.34, blue: 0.86)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    static func categorySymbol(_ categoryId: String) -> String {
        categoryId == "gemini" ? "sparkles" : "cpu"
    }
}

// MARK: - Store (event-driven kqueue file watcher — 0% idle CPU)

@MainActor
final class QuotaStore: ObservableObject {
    @Published var snapshot: QuotaSnapshot?
    @Published var lastError: String?
    @Published var now: Date = Date()
    @Published var isPinned: Bool = false
    @Published var isHovered: Bool = false

    let cacheDirURL: URL
    let cacheURL: URL
    private var lastModifiedDate: Date?
    private var dirWatcher: DispatchSourceFileSystemObject?
    private var fallbackTimer: Timer?
    private var tickTimer: Timer?
    var onDataChanged: (() -> Void)?

    init() {
        let envDir = ProcessInfo.processInfo.environment["PLUGIN_DATA"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let envDir, !envDir.isEmpty {
            self.cacheDirURL = URL(fileURLWithPath: envDir, isDirectory: true)
        } else {
            self.cacheDirURL = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(".gemini/antigravity/plugin_data/models-remaining", isDirectory: true)
        }
        self.cacheURL = cacheDirURL.appendingPathComponent("latest-quota.json")
        reloadIfNeeded(force: true)
        startDirectoryWatcher()
    }

    deinit {
        dirWatcher?.cancel()
        fallbackTimer?.invalidate()
        tickTimer?.invalidate()
    }

    private func startDirectoryWatcher() {
        dirWatcher?.cancel()
        dirWatcher = nil
        fallbackTimer?.invalidate()
        fallbackTimer = nil

        let fd = open(cacheDirURL.path, O_EVTONLY)
        guard fd >= 0 else {
            fallbackTimer = Timer.scheduledTimer(withTimeInterval: 30.0, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    if FileManager.default.fileExists(atPath: self.cacheDirURL.path) {
                        self.reloadIfNeeded(force: true)
                        self.startDirectoryWatcher()
                    }
                }
            }
            return
        }

        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd,
            eventMask: [.write, .rename, .delete, .extend, .attrib],
            queue: DispatchQueue.global(qos: .utility)
        )
        source.setEventHandler { [weak self] in
            Task { @MainActor in
                self?.reloadIfNeeded(force: false)
            }
        }
        source.setCancelHandler { [fd] in
            close(fd)
        }
        source.resume()
        self.dirWatcher = source
    }

    func setPopoverVisible(_ visible: Bool) {
        tickTimer?.invalidate()
        tickTimer = nil
        if visible {
            now = Date()
            if dirWatcher == nil {
                startDirectoryWatcher()
            }
            reloadIfNeeded(force: false)
            tickTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    self?.now = Date()
                }
            }
        }
    }

    func reloadIfNeeded(force: Bool) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: cacheURL.path) else {
            if force || snapshot != nil {
                snapshot = nil
                lastError = "尚未同步配额数据。请在 Antigravity 中运行 /models-remaining。"
                onDataChanged?()
            }
            return
        }

        let attrs = try? fm.attributesOfItem(atPath: cacheURL.path)
        let modDate = attrs?[.modificationDate] as? Date
        if !force, let modDate, let lastModifiedDate, modDate == lastModifiedDate {
            return
        }

        do {
            let data = try Data(contentsOf: cacheURL)
            let decoded = try JSONDecoder().decode(CachedQuotaFile.self, from: data)
            guard let snap = decoded.snapshot else {
                lastError = "快照格式较旧，请在 Antigravity 中运行一次 /models-remaining 更新。"
                onDataChanged?()
                return
            }
            self.lastModifiedDate = modDate
            self.snapshot = snap
            self.lastError = nil
            self.now = Date()
            onDataChanged?()
        } catch {
            self.lastError = "读取配额快照失败：\(error.localizedDescription)"
            onDataChanged?()
        }
    }
}

// MARK: - Top-Right Floating Pill View (sleek glass capsule inside Antigravity titlebar)

struct QuotaPillView: View {
    @ObservedObject var store: QuotaStore
    @Environment(\.colorScheme) private var colorScheme

    private var isActive: Bool { store.isHovered || store.isPinned }

    var body: some View {
        HStack(spacing: 7) {
            if let cats = store.snapshot?.categories, !cats.isEmpty {
                ForEach(Array(cats.enumerated()), id: \.element.id) { index, cat in
                    if index > 0 {
                        Rectangle()
                            .fill(Color.primary.opacity(0.14))
                            .frame(width: 1, height: 11)
                    }
                    pillMetric(cat)
                }
            } else {
                HStack(spacing: 5) {
                    Image(systemName: "gauge.with.dots.needle.0percent")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("Quota")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 25)
        .background(
            ZStack {
                Capsule().fill(.ultraThinMaterial)
                Capsule().fill(
                    LinearGradient(
                        colors: [
                            Color.white.opacity(colorScheme == .dark ? 0.09 : 0.45),
                            Color.clear
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
            }
        )
        .clipShape(Capsule())
        .overlay(
            Capsule()
                .strokeBorder(
                    isActive
                        ? LinearGradient(
                            colors: [Color.accentColor.opacity(0.85), Color.purple.opacity(0.55)],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        : LinearGradient(
                            colors: [
                                Color.primary.opacity(colorScheme == .dark ? 0.22 : 0.14),
                                Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.08)
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        ),
                    lineWidth: isActive ? 1.1 : 0.8
                )
        )
        .shadow(
            color: Color.black.opacity(colorScheme == .dark ? 0.32 : 0.10),
            radius: isActive ? 5 : 2.5,
            x: 0,
            y: 1
        )
        .animation(.easeOut(duration: 0.15), value: isActive)
    }

    private func pillMetric(_ cat: CategoryQuotaSummary) -> some View {
        let win = cat.fiveHour.available ? cat.fiveHour : cat.weekly
        let color = QuotaFormat.statusColor(win.status)
        return HStack(spacing: 4) {
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
                .shadow(color: color.opacity(0.6), radius: 2, x: 0, y: 0)

            Text(cat.shortLabel)
                .font(.system(size: 10.5, weight: .bold, design: .rounded))
                .foregroundStyle(.secondary)

            Text(QuotaFormat.shortPercent(win.remainingPercent))
                .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.primary)
                .fixedSize()
        }
    }
}

// MARK: - SwiftUI Hover Popover Content (Refined Glassmorphic Card)

struct QuotaPopoverView: View {
    @ObservedObject var store: QuotaStore
    @Environment(\.colorScheme) private var colorScheme
    let onRefresh: () -> Void
    let onTogglePin: () -> Void
    let onQuit: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            headerView

            Divider().opacity(0.55)

            if let snap = store.snapshot {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(snap.categories) { category in
                        categoryCard(category)
                    }

                    if snap.plan.availablePromptCredits != nil || snap.plan.availableFlowCredits != nil {
                        creditsRow(snap.plan)
                    }
                }
                .padding(12)
            } else {
                emptyStateView
                    .padding(20)
            }

            Divider().opacity(0.55)
            footerView
        }
        .frame(width: 342)
        .background(
            ZStack {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(.regularMaterial)
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                Color.white.opacity(colorScheme == .dark ? 0.06 : 0.35),
                                Color.clear
                            ],
                            startPoint: .top,
                            endPoint: .center
                        )
                    )
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [
                            Color.white.opacity(colorScheme == .dark ? 0.22 : 0.65),
                            Color.primary.opacity(colorScheme == .dark ? 0.12 : 0.10)
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
        )
    }

    private var headerView: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                Color(red: 0.20, green: 0.48, blue: 0.98),
                                Color(red: 0.45, green: 0.32, blue: 0.94)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: 28, height: 28)
                    .shadow(color: Color.indigo.opacity(0.32), radius: 4, x: 0, y: 2)

                Image(systemName: "gauge.with.dots.needle.67percent")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text("Models Limit")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.primary)

                    if let tier = store.snapshot?.plan.tierName ?? store.snapshot?.plan.planName {
                        Text(tier)
                            .font(.system(size: 9.5, weight: .semibold))
                            .padding(.horizontal, 6.5)
                            .padding(.vertical, 2)
                            .background(
                                Capsule().fill(Color.accentColor.opacity(colorScheme == .dark ? 0.22 : 0.12))
                            )
                            .foregroundStyle(Color.accentColor)
                    }
                }

                HStack(spacing: 4) {
                    Circle()
                        .fill(Color(red: 0.16, green: 0.78, blue: 0.52))
                        .frame(width: 5, height: 5)
                    Text(QuotaFormat.relativeAge(from: store.snapshot?.fetchedAt, now: store.now))
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            Button(action: onTogglePin) {
                Image(systemName: store.isPinned ? "pin.fill" : "pin")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(store.isPinned ? Color.accentColor : Color.secondary)
                    .frame(width: 24, height: 24)
                    .background(
                        Circle().fill(
                            store.isPinned
                                ? Color.accentColor.opacity(0.16)
                                : Color.primary.opacity(0.05)
                        )
                    )
            }
            .buttonStyle(.plain)
            .help(store.isPinned ? "取消固定" : "固定弹窗")
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
    }

    private func categoryCard(_ cat: CategoryQuotaSummary) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
                ZStack {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(QuotaFormat.categoryGradient(cat.id))
                        .frame(width: 20, height: 20)
                    Image(systemName: QuotaFormat.categorySymbol(cat.id))
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                }

                Text(cat.name)
                    .font(.system(size: 12.5, weight: .bold))
                    .foregroundStyle(.primary)

                Spacer()
            }

            VStack(spacing: 9) {
                windowRow(tag: "5H", title: "5 Hours", window: cat.fiveHour)
                Divider().opacity(0.35)
                windowRow(tag: "WK", title: "Weekly", window: cat.weekly)
            }
        }
        .padding(11)
        .background(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor).opacity(colorScheme == .dark ? 0.58 : 0.78))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.08), lineWidth: 0.8)
        )
    }

    private func windowRow(tag: String, title: String, window: QuotaWindow) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .center, spacing: 6) {
                Text(tag)
                    .font(.system(size: 9, weight: .bold, design: .rounded))
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1.5)
                    .background(
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(Color.primary.opacity(0.07))
                    )
                    .foregroundStyle(.secondary)

                Text(title)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(.secondary)

                Spacer()

                if window.available {
                    Text(QuotaFormat.percentString(window.remainingPercent))
                        .font(.system(size: 14.5, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(QuotaFormat.statusColor(window.status))
                } else {
                    Text(window.note ?? "暂无数据")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            }

            GradientProgressBar(
                fraction: window.available ? (window.remainingFraction ?? 0) : 0,
                gradient: QuotaFormat.statusGradient(window.status),
                glowColor: QuotaFormat.statusColor(window.status),
                height: 6.5
            )

            if window.available {
                HStack(spacing: 4) {
                    if let resetTime = window.resetTime, !resetTime.isEmpty {
                        Image(systemName: "clock")
                            .font(.system(size: 9.5))
                            .foregroundStyle(.tertiary)
                        Text(QuotaFormat.countdown(to: resetTime, now: store.now))
                            .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                            .foregroundStyle(.secondary)
                    } else if (window.remainingPercent ?? 0) >= 99.9 {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 9.5))
                            .foregroundStyle(QuotaFormat.statusColor("healthy"))
                        Text("满额可用")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                    }

                    Spacer()

                    let local = QuotaFormat.localTime(window.resetTime)
                    if !local.isEmpty {
                        Text("于 \(local) 重置")
                            .font(.system(size: 10))
                            .foregroundStyle(.tertiary)
                    }
                }
            }
        }
    }

    private func creditsRow(_ plan: PlanCreditsSummary) -> some View {
        HStack(spacing: 8) {
            if let prompt = plan.availablePromptCredits {
                creditTile(icon: "bolt.fill", iconColor: .blue, label: "Prompt", value: prompt)
            }
            if let flow = plan.availableFlowCredits {
                creditTile(icon: "wind", iconColor: .teal, label: "Flow", value: flow)
            }
        }
    }

    private func creditTile(icon: String, iconColor: Color, label: String, value: Int) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(iconColor)
            Text(label)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(.secondary)
            Spacer(minLength: 4)
            Text("\(value)")
                .font(.system(size: 11.5, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.primary)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor).opacity(colorScheme == .dark ? 0.50 : 0.72))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.8)
        )
    }

    private var emptyStateView: some View {
        VStack(spacing: 8) {
            Image(systemName: "sparkles")
                .font(.system(size: 22))
                .foregroundStyle(.secondary)
            Text(store.lastError ?? "暂无配额数据")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }

    private var footerView: some View {
        HStack(spacing: 8) {
            Button(action: onRefresh) {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 10.5, weight: .medium))
                    Text("刷新")
                        .font(.system(size: 11, weight: .medium))
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 3.5)
                .background(RoundedRectangle(cornerRadius: 6).fill(Color.primary.opacity(0.05)))
            }
            .buttonStyle(.plain)

            Spacer()

            Text("按住按钮可拖拽")
                .font(.system(size: 10))
                .foregroundStyle(.tertiary)

            Spacer()

            Button(action: onQuit) {
                Text("退出")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3.5)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
    }
}

struct GradientProgressBar: View {
    let fraction: Double
    let gradient: LinearGradient
    let glowColor: Color
    let height: CGFloat

    var body: some View {
        GeometryReader { geo in
            let clamped = max(0, min(1, fraction))
            let fillWidth = max(clamped > 0 ? height : 0, geo.size.width * clamped)
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.primary.opacity(0.08))
                if clamped > 0 {
                    Capsule()
                        .fill(gradient)
                        .frame(width: fillWidth)
                        .shadow(color: glowColor.opacity(0.28), radius: 3, x: 0, y: 1)
                        .animation(.easeOut(duration: 0.35), value: clamped)
                }
            }
        }
        .frame(height: height)
    }
}

// MARK: - Interactive Overlay View (Hover + Click + Drag to fine-tune position)

final class PillInteractiveView: NSView {
    var onMouseEntered: (() -> Void)?
    var onMouseExited: (() -> Void)?
    var onLeftClick: (() -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    var onDragDelta: ((CGFloat, CGFloat) -> Void)?
    var onDragEnded: (() -> Void)?

    private var trackingArea: NSTrackingArea?
    private var dragStartScreenPoint: NSPoint?
    private var lastDragScreenPoint: NSPoint?
    private var didDrag = false

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = trackingArea {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseEntered(with event: NSEvent) { onMouseEntered?() }
    override func mouseExited(with event: NSEvent) { onMouseExited?() }

    override func mouseDown(with event: NSEvent) {
        let pt = NSEvent.mouseLocation
        dragStartScreenPoint = pt
        lastDragScreenPoint = pt
        didDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        let pt = NSEvent.mouseLocation
        guard let start = dragStartScreenPoint, let last = lastDragScreenPoint else { return }
        if !didDrag && hypot(pt.x - start.x, pt.y - start.y) > 4 {
            didDrag = true
        }
        if didDrag {
            let dx = pt.x - last.x
            let dy = pt.y - last.y
            lastDragScreenPoint = pt
            onDragDelta?(dx, dy)
        }
    }

    override func mouseUp(with event: NSEvent) {
        if didDrag {
            onDragEnded?()
        } else {
            onLeftClick?()
        }
        dragStartScreenPoint = nil
        lastDragScreenPoint = nil
        didDrag = false
    }

    override func rightMouseUp(with event: NSEvent) {
        onRightClick?(event)
    }
}

// MARK: - Non-activating Floating Panels

final class FloatingQuotaPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// MARK: - Antigravity Window Tracker

struct AntigravityWindowTracker {
    static let targetBundleId = "com.google.antigravity"

    static func isAntigravityFrontmost() -> Bool {
        NSWorkspace.shared.frontmostApplication?.bundleIdentifier == targetBundleId
    }

    static func frontmostWindowAppKitFrame() -> NSRect? {
        guard let agyApp = NSWorkspace.shared.runningApplications.first(where: {
            $0.bundleIdentifier == targetBundleId && !$0.isHidden
        }) else {
            return nil
        }

        let targetPid = agyApp.processIdentifier
        guard let rawList = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements],
            kCGNullWindowID
        ) as? [[String: Any]] else {
            return nil
        }

        let primaryHeight = NSScreen.screens.first?.frame.height ?? CGDisplayBounds(CGMainDisplayID()).height

        for info in rawList {
            guard let pid = info[kCGWindowOwnerPID as String] as? pid_t, pid == targetPid else { continue }
            let layer = info[kCGWindowLayer as String] as? Int ?? -1
            guard layer == 0 else { continue }
            guard let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
                  let cgRect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else {
                continue
            }
            guard cgRect.width >= 360 && cgRect.height >= 240 else { continue }

            let appKitY = primaryHeight - cgRect.origin.y - cgRect.size.height
            return NSRect(x: cgRect.origin.x, y: appKitY, width: cgRect.size.width, height: cgRect.size.height)
        }
        return nil
    }
}

// MARK: - App Delegate

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private static let rightInsetKey = "overlayRightInset"
    private static let topInsetKey = "overlayTopInset"
    private static let defaultRightInset: CGFloat = 148
    private static let defaultTopInset: CGFloat = 7

    private var pillPanel: FloatingQuotaPanel!
    private var pillHosting: NSHostingController<QuotaPillView>!
    private var popupPanel: FloatingQuotaPanel!
    private var popupHosting: NSHostingController<QuotaPopoverView>!

    private let store = QuotaStore()
    private var windowTrackTimer: Timer?
    private var hoverPollTimer: Timer?
    private var outsideSince: Date?
    private var globalClickMonitor: Any?
    private var lastAgyFrame: NSRect?

    private var rightInset: CGFloat {
        get {
            let v = UserDefaults.standard.object(forKey: Self.rightInsetKey) as? Double
            return v.map { CGFloat($0) } ?? Self.defaultRightInset
        }
        set { UserDefaults.standard.set(Double(newValue), forKey: Self.rightInsetKey) }
    }

    private var topInset: CGFloat {
        get {
            let v = UserDefaults.standard.object(forKey: Self.topInsetKey) as? Double
            return v.map { CGFloat($0) } ?? Self.defaultTopInset
        }
        set { UserDefaults.standard.set(Double(newValue), forKey: Self.topInsetKey) }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        configurePillPanel()
        configurePopupPanel()
        observeWorkspaceEvents()

        store.onDataChanged = { [weak self] in
            self?.syncPillPosition(force: true)
            if self?.popupPanel.isVisible == true {
                self?.repositionPopup()
            }
        }

        updateVisibilityForActiveApp()
    }

    private func configurePillPanel() {
        pillHosting = NSHostingController(rootView: QuotaPillView(store: store))

        let container = PillInteractiveView(frame: NSRect(x: 0, y: 0, width: 136, height: 27))
        pillHosting.view.frame = container.bounds
        pillHosting.view.autoresizingMask = [.width, .height]
        container.addSubview(pillHosting.view)

        container.onMouseEntered = { [weak self] in
            Task { @MainActor in self?.handleHoverEnter() }
        }
        container.onMouseExited = { [weak self] in
            Task { @MainActor in self?.scheduleHoverPollIfNeeded() }
        }
        container.onLeftClick = { [weak self] in
            Task { @MainActor in self?.handlePillClick() }
        }
        container.onRightClick = { [weak self] event in
            Task { @MainActor in self?.showContextMenu(with: event) }
        }
        container.onDragDelta = { [weak self] dx, dy in
            Task { @MainActor in self?.handlePillDrag(dx: dx, dy: dy) }
        }
        container.onDragEnded = { [weak self] in
            Task { @MainActor in
                if self?.popupPanel.isVisible == true {
                    self?.repositionPopup()
                }
            }
        }

        pillPanel = FloatingQuotaPanel(
            contentRect: NSRect(x: 0, y: 0, width: 136, height: 27),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        pillPanel.level = .floating
        pillPanel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient]
        pillPanel.isOpaque = false
        pillPanel.backgroundColor = .clear
        pillPanel.hasShadow = false
        pillPanel.hidesOnDeactivate = false
        pillPanel.isMovable = false
        pillPanel.contentView = container
    }

    private func configurePopupPanel() {
        let rootView = QuotaPopoverView(
            store: store,
            onRefresh: { [weak self] in self?.store.reloadIfNeeded(force: true) },
            onTogglePin: { [weak self] in self?.handlePillClick() },
            onQuit: { NSApp.terminate(nil) }
        )
        popupHosting = NSHostingController(rootView: rootView)

        popupPanel = FloatingQuotaPanel(
            contentRect: NSRect(x: 0, y: 0, width: 342, height: 300),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        popupPanel.level = .popUpMenu
        popupPanel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient]
        popupPanel.isOpaque = false
        popupPanel.backgroundColor = .clear
        popupPanel.hasShadow = true
        popupPanel.hidesOnDeactivate = false
        popupPanel.isMovable = false
        popupPanel.contentViewController = popupHosting
    }

    private func observeWorkspaceEvents() {
        let nc = NSWorkspace.shared.notificationCenter
        let events: [NSNotification.Name] = [
            NSWorkspace.didActivateApplicationNotification,
            NSWorkspace.didDeactivateApplicationNotification,
            NSWorkspace.didHideApplicationNotification,
            NSWorkspace.didUnhideApplicationNotification,
            NSWorkspace.didTerminateApplicationNotification,
            NSWorkspace.activeSpaceDidChangeNotification,
        ]
        for name in events {
            nc.addObserver(self, selector: #selector(workspaceDidChange(_:)), name: name, object: nil)
        }
    }

    @objc private func workspaceDidChange(_ notification: Notification) {
        updateVisibilityForActiveApp()
    }

    private func updateVisibilityForActiveApp() {
        if AntigravityWindowTracker.isAntigravityFrontmost() {
            startWindowTrackTimer()
            syncPillPosition(force: true)
        } else {
            stopWindowTrackTimer()
            hideAll()
        }
    }

    private func startWindowTrackTimer() {
        guard windowTrackTimer == nil else { return }
        windowTrackTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.syncPillPosition(force: false) }
        }
    }

    private func stopWindowTrackTimer() {
        windowTrackTimer?.invalidate()
        windowTrackTimer = nil
    }

    private func syncPillPosition(force: Bool) {
        guard AntigravityWindowTracker.isAntigravityFrontmost(),
              let agyFrame = AntigravityWindowTracker.frontmostWindowAppKitFrame() else {
            hideAll()
            return
        }

        pillHosting.view.layoutSubtreeIfNeeded()
        let fitting = pillHosting.view.fittingSize
        let pillWidth = max(88, ceil(fitting.width) + 6)
        let pillHeight: CGFloat = 29

        let clampedRight = min(max(rightInset, 8), max(8, agyFrame.width - pillWidth - 80))
        let clampedTop = min(max(topInset, 4), max(4, agyFrame.height - pillHeight - 8))

        let originX = agyFrame.maxX - clampedRight - pillWidth
        let originY = agyFrame.maxY - clampedTop - pillHeight
        let targetFrame = NSRect(x: originX, y: originY, width: pillWidth, height: pillHeight)

        if force || pillPanel.frame != targetFrame || lastAgyFrame != agyFrame {
            lastAgyFrame = agyFrame
            pillPanel.setFrame(targetFrame, display: true)
            if popupPanel.isVisible {
                repositionPopup()
            }
        }

        if !pillPanel.isVisible {
            pillPanel.orderFrontRegardless()
        }
    }

    private func hideAll() {
        store.isHovered = false
        closePopup(animated: false)
        if pillPanel.isVisible {
            pillPanel.orderOut(nil)
        }
        lastAgyFrame = nil
    }

    private func handlePillDrag(dx: CGFloat, dy: CGFloat) {
        guard let agyFrame = lastAgyFrame ?? AntigravityWindowTracker.frontmostWindowAppKitFrame() else { return }
        let pillW = pillPanel.frame.width
        let pillH = pillPanel.frame.height
        rightInset = min(max(rightInset - dx, 8), max(8, agyFrame.width - pillW - 80))
        topInset = min(max(topInset - dy, 4), max(4, agyFrame.height - pillH - 8))
        syncPillPosition(force: true)
    }

    private func resetPillPosition() {
        rightInset = Self.defaultRightInset
        topInset = Self.defaultTopInset
        syncPillPosition(force: true)
    }

    private func computePopupFrame() -> NSRect? {
        guard pillPanel.isVisible else { return nil }
        popupHosting.view.layoutSubtreeIfNeeded()
        let fitting = popupHosting.view.fittingSize
        let panelWidth = max(342, fitting.width)
        let panelHeight = max(180, fitting.height)

        let pillRect = pillPanel.frame
        let screen = pillPanel.screen ?? NSScreen.main
        let visibleFrame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let gap: CGFloat = 6
        let topY = pillRect.minY - gap
        let originY = max(visibleFrame.minY + 8, topY - panelHeight)

        let margin: CGFloat = 8
        let idealX = pillRect.maxX - panelWidth
        let originX = min(max(idealX, visibleFrame.minX + margin), visibleFrame.maxX - panelWidth - margin)

        return NSRect(x: originX, y: originY, width: panelWidth, height: panelHeight)
    }

    private func repositionPopup() {
        guard let targetFrame = computePopupFrame() else { return }
        if popupPanel.frame != targetFrame {
            popupPanel.setFrame(targetFrame, display: true)
        }
    }

    private func handleHoverEnter() {
        outsideSince = nil
        store.isHovered = true
        if !popupPanel.isVisible {
            store.isPinned = false
            openPopup()
        }
        scheduleHoverPollIfNeeded()
    }

    private func handlePillClick() {
        if popupPanel.isVisible && store.isPinned {
            store.isPinned = false
            closePopup(animated: true)
        } else if popupPanel.isVisible {
            store.isPinned = true
            stopHoverPoll()
            installOutsideClickMonitor()
        } else {
            store.isPinned = true
            openPopup()
            installOutsideClickMonitor()
        }
    }

    private func showContextMenu(with event: NSEvent) {
        let menu = NSMenu()
        let refreshItem = NSMenuItem(title: "刷新额度", action: #selector(menuRefresh), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)

        let resetItem = NSMenuItem(title: "重置右上角默认位置", action: #selector(menuResetPos), keyEquivalent: "")
        resetItem.target = self
        menu.addItem(resetItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出 Models Remaining", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        if let contentView = pillPanel.contentView {
            NSMenu.popUpContextMenu(menu, with: event, for: contentView)
        }
    }

    @objc private func menuRefresh() { store.reloadIfNeeded(force: true) }
    @objc private func menuResetPos() { resetPillPosition() }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    private func openPopup() {
        store.setPopoverVisible(true)
        guard let targetFrame = computePopupFrame() else { return }
        if !popupPanel.isVisible {
            var startFrame = targetFrame
            startFrame.origin.y += 5
            popupPanel.setFrame(startFrame, display: true)
            popupPanel.alphaValue = 0
            popupPanel.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.14
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                popupPanel.animator().alphaValue = 1
                popupPanel.animator().setFrame(targetFrame, display: true)
            }
        } else {
            repositionPopup()
        }
        if !store.isPinned {
            scheduleHoverPollIfNeeded()
        }
    }

    private func closePopup(animated: Bool) {
        stopHoverPoll()
        removeOutsideClickMonitor()
        store.isPinned = false
        store.isHovered = false
        store.setPopoverVisible(false)
        guard popupPanel.isVisible else { return }
        if animated {
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.1
                popupPanel.animator().alphaValue = 0
            }, completionHandler: { [weak self] in
                Task { @MainActor in
                    self?.popupPanel.orderOut(nil)
                    self?.popupPanel.alphaValue = 1
                }
            })
        } else {
            popupPanel.orderOut(nil)
            popupPanel.alphaValue = 1
        }
    }

    private func installOutsideClickMonitor() {
        removeOutsideClickMonitor()
        globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.popupPanel.isVisible, self.store.isPinned else { return }
                let mouse = NSEvent.mouseLocation
                if !self.popupPanel.frame.contains(mouse) && !self.pillPanel.frame.contains(mouse) {
                    self.closePopup(animated: true)
                }
            }
        }
    }

    private func removeOutsideClickMonitor() {
        if let monitor = globalClickMonitor {
            NSEvent.removeMonitor(monitor)
            globalClickMonitor = nil
        }
    }

    private func scheduleHoverPollIfNeeded() {
        guard !store.isPinned, hoverPollTimer == nil else { return }
        hoverPollTimer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.checkHoverBounds() }
        }
    }

    private func stopHoverPoll() {
        hoverPollTimer?.invalidate()
        hoverPollTimer = nil
        outsideSince = nil
    }

    private func checkHoverBounds() {
        guard popupPanel.isVisible, !store.isPinned else {
            stopHoverPoll()
            return
        }

        let mouse = NSEvent.mouseLocation
        var inside = false

        let pillRect = pillPanel.frame
        let bridgeBottom = min(pillRect.minY, popupPanel.frame.maxY)
        let bridgeRect = NSRect(
            x: pillRect.minX - 8,
            y: bridgeBottom,
            width: pillRect.width + 16,
            height: pillRect.maxY - bridgeBottom + 6
        )
        if bridgeRect.contains(mouse) { inside = true }

        if !inside && popupPanel.frame.insetBy(dx: -6, dy: -6).contains(mouse) {
            inside = true
        }

        if inside {
            outsideSince = nil
        } else if let started = outsideSince {
            if Date().timeIntervalSince(started) >= 0.16 {
                closePopup(animated: true)
            }
        } else {
            outsideSince = Date()
        }
    }
}

@main
struct ModelsRemainingBarApp {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.run()
    }
}
