import AppKit
import CoreGraphics
import Darwin
import Foundation
import SwiftUI

// MARK: - Data Models (matching latest-quota.json v3 & v4)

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

struct ContextWindowInfo: Codable {
    let usedTokens: Int
    let windowLimitTokens: Int
    let usagePercent: Double
    let status: String
    let compacted: Bool
    let compactionCount: Int
    let lastCompactedAt: String?
}

struct CurrentConversationMetrics: Codable {
    let conversationId: String
    let title: String
    let modelId: String?
    let modelDisplayName: String
    let status: String
    let updatedAt: String?
    let totalTokens: Int
    let inputTokens: Int
    let cacheReadTokens: Int
    let outputTokens: Int
    let cacheHitRate: Double?
    let turns: Int
    let estimatedCostUsd: Double
    let avgTokensPerSec: Double?
    let latestTokensPerSec: Double?
    let context: ContextWindowInfo
}

struct SubtaskItem: Codable, Identifiable {
    let id: String
    let agentName: String
    let title: String
    let status: String
    let stepCount: Int
    let updatedAt: String?
    let parentConversationId: String
}

struct SubtasksSummary: Codable {
    let runningCount: Int
    let completedCount: Int
    let killedCount: Int
    let totalCount: Int
    let items: [SubtaskItem]
    let globalRunningCount: Int
    let globalCompletedCount: Int
    let globalTotalCount: Int
}

struct DailyActivityPoint: Codable, Identifiable {
    var id: String { date }
    let date: String
    let totalTokens: Int
    let outputTokens: Int
    let estimatedCostUsd: Double
    let turns: Int
    let conversations: Int
    let level: Int
}

struct ModelUsageEntry: Codable, Identifiable {
    var id: String { modelId }
    let modelId: String
    let displayName: String
    let category: String
    let turns: Int
    let totalTokens: Int
    let outputTokens: Int
    let estimatedCostUsd: Double
    let sharePercent: Double
}

struct TopConversationEntry: Codable, Identifiable {
    var id: String { conversationId }
    let conversationId: String
    let title: String
    let modelDisplayName: String
    let totalTokens: Int
    let outputTokens: Int
    let estimatedCostUsd: Double
    let turns: Int
    let compactionCount: Int
    let lastActiveAt: String?
}

struct TodayUsage: Codable {
    let date: String
    let totalTokens: Int
    let inputTokens: Int
    let cacheReadTokens: Int
    let outputTokens: Int
    let estimatedCostUsd: Double
    let turns: Int
    let conversations: Int
}

struct Last30DaysUsage: Codable {
    let activeDays: Int
    let currentStreakDays: Int
    let totalTokens: Int
    let estimatedCostUsd: Double
    let totalTurns: Int
    let totalConversations: Int
    let daily: [DailyActivityPoint]
}

struct PersonalUsageStats: Codable {
    let today: TodayUsage
    let last30Days: Last30DaysUsage
    let mostUsedModel: ModelUsageEntry?
    let topModels: [ModelUsageEntry]
    let topConversations: [TopConversationEntry]
}

struct TelemetrySnapshot: Codable {
    let generatedAt: String
    let currentConversation: CurrentConversationMetrics?
    let subtasks: SubtasksSummary
    let usageStats: PersonalUsageStats
}

struct QuotaSnapshot: Codable {
    let fetchedAt: String
    let source: String?
    let plan: PlanCreditsSummary
    let categories: [CategoryQuotaSummary]
    let stats: QuotaStats
    let telemetry: TelemetrySnapshot?
}

enum PopoverTab: String, CaseIterable, Identifiable {
    case quota = "quota"
    case session = "session"
    case stats = "stats"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .quota: return "额度"
        case .session: return "当前对话"
        case .stats: return "用量统计"
        }
    }

    var icon: String {
        switch self {
        case .quota: return "gauge.with.dots.needle.67percent"
        case .session: return "waveform.path.ecg"
        case .stats: return "chart.bar.xaxis"
        }
    }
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

    static func ageSeconds(from iso: String?, now: Date) -> Int? {
        guard let date = parseISO(iso) else { return nil }
        return max(0, Int(now.timeIntervalSince(date)))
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
        guard let diff = ageSeconds(from: iso, now: now) else { return "尚未同步" }
        if diff < 5 { return "刚刚" }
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

    static func compactTokens(_ tokens: Int) -> String {
        let d = Double(tokens)
        if d >= 1_000_000 { return String(format: "%.2fM", d / 1_000_000) }
        if d >= 1_000 { return String(format: "%.1fK", d / 1_000) }
        return "\(tokens)"
    }

    static func usd(_ value: Double) -> String {
        if value > 0 && value < 0.01 {
            return String(format: "$%.4f", value)
        }
        return String(format: "$%.2f", value)
    }

    static func statusColor(_ status: String) -> Color {
        switch status {
        case "healthy":
            return Color(red: 0.14, green: 0.78, blue: 0.50)
        case "moderate":
            return Color(red: 0.96, green: 0.66, blue: 0.14)
        case "low":
            return Color(red: 0.98, green: 0.45, blue: 0.16)
        case "exhausted":
            return Color(red: 0.94, green: 0.27, blue: 0.29)
        default:
            return Color.secondary
        }
    }

    static func statusBlockGradient(_ status: String) -> LinearGradient {
        switch status {
        case "healthy":
            return LinearGradient(
                colors: [Color(red: 0.22, green: 0.86, blue: 0.56), Color(red: 0.10, green: 0.70, blue: 0.44)],
                startPoint: .top,
                endPoint: .bottom
            )
        case "moderate":
            return LinearGradient(
                colors: [Color(red: 0.99, green: 0.76, blue: 0.24), Color(red: 0.92, green: 0.56, blue: 0.10)],
                startPoint: .top,
                endPoint: .bottom
            )
        case "low":
            return LinearGradient(
                colors: [Color(red: 1.00, green: 0.56, blue: 0.24), Color(red: 0.92, green: 0.34, blue: 0.14)],
                startPoint: .top,
                endPoint: .bottom
            )
        case "exhausted":
            return LinearGradient(
                colors: [Color(red: 0.98, green: 0.36, blue: 0.38), Color(red: 0.84, green: 0.18, blue: 0.22)],
                startPoint: .top,
                endPoint: .bottom
            )
        default:
            return LinearGradient(
                colors: [Color.secondary.opacity(0.45), Color.secondary.opacity(0.30)],
                startPoint: .top,
                endPoint: .bottom
            )
        }
    }

    static func heatColor(_ level: Int, dark: Bool) -> Color {
        switch level {
        case 1: return Color(red: 0.16, green: 0.78, blue: 0.52).opacity(dark ? 0.32 : 0.28)
        case 2: return Color(red: 0.16, green: 0.78, blue: 0.52).opacity(dark ? 0.56 : 0.52)
        case 3: return Color(red: 0.10, green: 0.72, blue: 0.46).opacity(dark ? 0.82 : 0.78)
        case 4: return dark ? Color(red: 0.22, green: 0.88, blue: 0.60) : Color(red: 0.08, green: 0.56, blue: 0.32)
        default: return Color.primary.opacity(dark ? 0.10 : 0.08)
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

    static func rankBadgeColor(_ index: Int) -> Color {
        switch index {
        case 0: return Color(red: 0.96, green: 0.68, blue: 0.15)
        case 1: return Color(red: 0.58, green: 0.65, blue: 0.75)
        case 2: return Color(red: 0.82, green: 0.50, blue: 0.28)
        default: return Color.secondary
        }
    }
}

// MARK: - Store (event-driven kqueue file watcher + async refresh)

@MainActor
final class QuotaStore: ObservableObject {
    @Published var snapshot: QuotaSnapshot?
    @Published var lastError: String?
    @Published var now: Date = Date()
    @Published var isPinned: Bool = false
    @Published var isHovered: Bool = false
    @Published var isRefreshing: Bool = false
    @Published var refreshNotice: String?
    @Published var copyNotice: String?
    @Published var activeTab: PopoverTab = .quota

    let cacheDirURL: URL
    let cacheURL: URL
    let hasLiveCredentials: Bool
    private var lastModifiedDate: Date?
    private var lastFileSize: UInt64?
    private var dirWatcher: DispatchSourceFileSystemObject?
    private var fallbackTimer: Timer?
    private var tickTimer: Timer?
    private var telemetryRefreshTimer: Timer?
    private var noticeClearTask: Task<Void, Never>?
    private var copyClearTask: Task<Void, Never>?
    private var lastTelemetryTrigger: Date = .distantPast
    private var isRunningTelemetryHelper: Bool = false
    var onDataChanged: (() -> Void)?

    init() {
        let env = ProcessInfo.processInfo.environment
        self.hasLiveCredentials = !(env["ANTIGRAVITY_CSRF_TOKEN"]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
            || !(env["ANTIGRAVITY_LS_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)

        let envDir = env["PLUGIN_DATA"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let envDir, !envDir.isEmpty {
            self.cacheDirURL = URL(fileURLWithPath: envDir, isDirectory: true)
        } else {
            self.cacheDirURL = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(".gemini/antigravity/plugin_data/models-remaining", isDirectory: true)
        }
        self.cacheURL = cacheDirURL.appendingPathComponent("latest-quota.json")
        reloadIfNeeded(force: true)
        startDirectoryWatcher()
        triggerRefresh(force: true, showFeedback: false)
    }

    deinit {
        dirWatcher?.cancel()
        fallbackTimer?.invalidate()
        tickTimer?.invalidate()
        telemetryRefreshTimer?.invalidate()
        noticeClearTask?.cancel()
        copyClearTask?.cancel()
    }

    private func resolveNodeExecutable() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            "\(home)/.volta/bin/node",
            "\(home)/.asdf/shims/node",
            "\(home)/.mise/shims/node",
        ]
        let fm = FileManager.default
        for path in candidates where fm.isExecutableFile(atPath: path) {
            return path
        }
        if let pathEnv = ProcessInfo.processInfo.environment["PATH"] {
            for dir in pathEnv.split(separator: ":") {
                let candidate = "\(dir)/node"
                if fm.isExecutableFile(atPath: candidate) {
                    return candidate
                }
            }
        }
        return nil
    }

    private func resolveFetchScriptPath() -> String? {
        let fm = FileManager.default
        let installed = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".gemini/config/plugins/models-remaining/dist/fetch-quota.mjs").path
        if fm.fileExists(atPath: installed) {
            return installed
        }
        let sibling = Bundle.main.bundleURL
            .deletingLastPathComponent()
            .appendingPathComponent("fetch-quota.mjs").path
        if fm.fileExists(atPath: sibling) {
            return sibling
        }
        return nil
    }

    private func flashNotice(_ message: String) {
        noticeClearTask?.cancel()
        refreshNotice = message
        noticeClearTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_200_000_000)
            guard !Task.isCancelled else { return }
            self?.refreshNotice = nil
        }
    }

    func copyQuotaSyncCommand() {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString("/models-remaining", forType: .string)
        copyClearTask?.cancel()
        copyNotice = "已复制 /models-remaining"
        copyClearTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_400_000_000)
            guard !Task.isCancelled else { return }
            self?.copyNotice = nil
        }
    }

    func manualRefresh() {
        triggerRefresh(force: true, showFeedback: true)
    }

    func triggerRefresh(force: Bool = false, showFeedback: Bool = false) {
        if isRunningTelemetryHelper { return }
        if !force && Date().timeIntervalSince(lastTelemetryTrigger) < 3.0 {
            return
        }
        guard let nodePath = resolveNodeExecutable(),
              let scriptPath = resolveFetchScriptPath() else {
            reloadIfNeeded(force: true)
            if showFeedback {
                flashNotice("未找到 node")
            }
            return
        }

        lastTelemetryTrigger = Date()
        isRunningTelemetryHelper = true
        if showFeedback {
            isRefreshing = true
            refreshNotice = nil
        }

        let liveArgs = hasLiveCredentials
            ? [scriptPath, "--quiet"]
            : [scriptPath, "--telemetry-only", "--quiet"]

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: nodePath)
            proc.arguments = liveArgs
            var env = ProcessInfo.processInfo.environment
            let existingPath = env["PATH"] ?? ""
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\(existingPath)"
            proc.environment = env
            let errPipe = Pipe()
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = errPipe

            var exitCode: Int32 = -1
            var errMsg: String?
            do {
                try proc.run()
                proc.waitUntilExit()
                exitCode = proc.terminationStatus
                if exitCode != 0 {
                    let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
                    errMsg = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                }
            } catch {
                errMsg = error.localizedDescription
            }

            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isRunningTelemetryHelper = false
                self.isRefreshing = false
                self.reloadIfNeeded(force: true)
                if showFeedback {
                    if exitCode == 0 {
                        self.flashNotice(self.hasLiveCredentials ? "额度与用量已刷新" : "用量已刷新")
                    } else {
                        self.flashNotice(errMsg?.isEmpty == false ? "刷新失败" : "已重载缓存")
                    }
                }
            }
        }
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
                self?.reloadIfNeeded(force: true)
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
        telemetryRefreshTimer?.invalidate()
        telemetryRefreshTimer = nil

        if visible {
            now = Date()
            if dirWatcher == nil {
                startDirectoryWatcher()
            }
            reloadIfNeeded(force: true)
            triggerRefresh(force: false, showFeedback: false)
            tickTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    self?.now = Date()
                }
            }
            telemetryRefreshTimer = Timer.scheduledTimer(withTimeInterval: 6.0, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    self?.triggerRefresh(force: false, showFeedback: false)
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
        let fileSize = (attrs?[.size] as? NSNumber)?.uint64Value
        if !force, let modDate, let lastModifiedDate, modDate == lastModifiedDate, fileSize == lastFileSize {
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
            self.lastFileSize = fileSize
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

// MARK: - Cursor & Hover Helpers

struct PointingHandModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .onHover { hovering in
                if hovering {
                    NSCursor.pointingHand.set()
                } else {
                    NSCursor.arrow.set()
                }
            }
            .onDisappear {
                NSCursor.arrow.set()
            }
    }
}

extension View {
    func pointingHandCursor() -> some View {
        modifier(PointingHandModifier())
    }
}

// MARK: - 20-Segment Rectangular Block Progress Bar

struct SegmentedBlockProgressBar: View {
    let fraction: Double
    let status: String
    let height: CGFloat
    let segments: Int = 20
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let clamped = max(0, min(1, fraction))
        let scaled = clamped * Double(segments)
        let fullCount = Int(floor(scaled))
        let partial = scaled - Double(fullCount)
        let blockGradient = QuotaFormat.statusBlockGradient(status)
        let glowColor = QuotaFormat.statusColor(status)

        HStack(spacing: 2.5) {
            ForEach(0..<segments, id: \.self) { idx in
                let cellFill: Double = {
                    if idx < fullCount { return 1.0 }
                    if idx == fullCount && partial >= 0.08 { return partial }
                    return 0.0
                }()

                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                            .fill(Color.primary.opacity(colorScheme == .dark ? 0.11 : 0.075))
                            .overlay(
                                RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                    .strokeBorder(Color.primary.opacity(colorScheme == .dark ? 0.09 : 0.06), lineWidth: 0.5)
                            )
                        if cellFill > 0 {
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(blockGradient)
                                .frame(width: max(2.5, geo.size.width * cellFill))
                                .shadow(color: glowColor.opacity(colorScheme == .dark ? 0.22 : 0.14), radius: 1.5, x: 0, y: 0.5)
                        }
                    }
                }
                .frame(height: height)
            }
        }
        .frame(height: height)
        .animation(.easeOut(duration: 0.25), value: clamped)
    }
}

// MARK: - Full-Hit-Area Segmented Tab Button

struct TabSegmentButton: View {
    let tab: PopoverTab
    let isSelected: Bool
    let badgeCount: Int
    let namespace: Namespace.ID
    let action: () -> Void
    @State private var isHovered = false
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4.5) {
                Image(systemName: tab.icon)
                    .font(.system(size: 10.5, weight: isSelected ? .bold : .semibold))
                Text(tab.label)
                    .font(.system(size: 11.5, weight: isSelected ? .bold : .medium))
                if badgeCount > 0 {
                    Text("\(badgeCount)")
                        .font(.system(size: 9, weight: .bold, design: .rounded))
                        .padding(.horizontal, 4.5)
                        .padding(.vertical, 0.5)
                        .background(Capsule().fill(Color.accentColor.opacity(0.22)))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background {
                if isSelected {
                    RoundedRectangle(cornerRadius: 7.5, style: .continuous)
                        .fill(
                            colorScheme == .dark
                                ? Color.white.opacity(0.14)
                                : Color.white.opacity(0.92)
                        )
                        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.25 : 0.08), radius: 2, x: 0, y: 1)
                        .matchedGeometryEffect(id: "activeTabPill", in: namespace)
                } else if isHovered {
                    RoundedRectangle(cornerRadius: 7.5, style: .continuous)
                        .fill(Color.primary.opacity(colorScheme == .dark ? 0.07 : 0.05))
                }
            }
            .foregroundStyle(isSelected ? Color.primary : (isHovered ? Color.primary.opacity(0.82) : Color.secondary))
            .contentShape(RoundedRectangle(cornerRadius: 7.5, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            withAnimation(.easeOut(duration: 0.12)) {
                isHovered = hovering
            }
            if hovering {
                NSCursor.pointingHand.set()
            } else {
                NSCursor.arrow.set()
            }
        }
        .onDisappear {
            NSCursor.arrow.set()
        }
    }
}

// MARK: - Hoverable Interactive Button Style

struct PillFooterButton: View {
    let icon: String?
    let title: String
    let isSpinning: Bool
    let accentColor: Color?
    let isDestructive: Bool
    let isDisabled: Bool
    let helpText: String
    let action: () -> Void
    @State private var isHovered = false
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4.5) {
                if isSpinning {
                    ProgressView()
                        .controlSize(.mini)
                        .scaleEffect(0.68)
                        .frame(width: 11, height: 11)
                } else if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 10.5, weight: .semibold))
                }
                Text(title)
                    .font(.system(size: 11, weight: .medium))
                    .lineLimit(1)
            }
            .foregroundStyle(foregroundColor)
            .padding(.horizontal, 8.5)
            .padding(.vertical, 4.5)
            .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(backgroundColor)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .strokeBorder(borderColor, lineWidth: 0.6)
            )
            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .help(helpText)
        .onHover { hovering in
            withAnimation(.easeOut(duration: 0.12)) {
                isHovered = hovering
            }
            if hovering && !isDisabled {
                NSCursor.pointingHand.set()
            } else {
                NSCursor.arrow.set()
            }
        }
        .onDisappear {
            NSCursor.arrow.set()
        }
    }

    private var foregroundColor: Color {
        if let accentColor { return accentColor }
        if isDestructive && isHovered { return QuotaFormat.statusColor("exhausted") }
        return isHovered ? .primary : .secondary
    }

    private var backgroundColor: Color {
        if let accentColor {
            return accentColor.opacity(isHovered ? 0.18 : 0.12)
        }
        if isDestructive && isHovered {
            return QuotaFormat.statusColor("exhausted").opacity(0.12)
        }
        return Color.primary.opacity(isHovered ? (colorScheme == .dark ? 0.12 : 0.08) : (colorScheme == .dark ? 0.06 : 0.04))
    }

    private var borderColor: Color {
        if let accentColor { return accentColor.opacity(0.28) }
        return Color.primary.opacity(isHovered ? 0.14 : 0.06)
    }
}

// MARK: - Top-Right Floating Pill View (🔝 窗口顶部 · 额度与用量)

struct QuotaPillView: View {
    @ObservedObject var store: QuotaStore
    @Environment(\.colorScheme) private var colorScheme

    private var isActive: Bool { store.isHovered || store.isPinned }

    var body: some View {
        HStack(spacing: 7) {
            if let cats = store.snapshot?.categories, !cats.isEmpty {
                ForEach(Array(cats.enumerated()), id: \.element.id) { index, cat in
                    if index > 0 {
                        pillDivider
                    }
                    pillMetric(cat)
                }

                if let conv = store.snapshot?.telemetry?.currentConversation {
                    pillDivider
                    pillContextBadge(conv.context)
                }

                if let sub = store.snapshot?.telemetry?.subtasks,
                   (sub.runningCount > 0 || sub.globalRunningCount > 0) {
                    let activeCount = sub.runningCount > 0 ? sub.runningCount : sub.globalRunningCount
                    pillDivider
                    HStack(spacing: 3) {
                        Circle()
                            .fill(Color.accentColor)
                            .frame(width: 5.5, height: 5.5)
                        Text("\(activeCount)")
                            .font(.system(size: 11, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(Color.accentColor)
                            .fixedSize()
                    }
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
        .padding(.horizontal, 10.5)
        .frame(height: 26)
        .background(
            Capsule()
                .fill(
                    isActive
                        ? Color.primary.opacity(colorScheme == .dark ? 0.12 : 0.07)
                        : Color.clear
                )
        )
        .clipShape(Capsule())
        .overlay(
            Capsule()
                .strokeBorder(
                    Color.primary.opacity(isActive ? (colorScheme == .dark ? 0.28 : 0.20) : (colorScheme == .dark ? 0.14 : 0.10)),
                    lineWidth: isActive ? 0.95 : 0.75
                )
        )
        .animation(.easeOut(duration: 0.15), value: isActive)
    }

    private var pillDivider: some View {
        Rectangle()
            .fill(Color.primary.opacity(0.14))
            .frame(width: 1, height: 11)
    }

    private func pillMetric(_ cat: CategoryQuotaSummary) -> some View {
        let win = cat.fiveHour.available ? cat.fiveHour : cat.weekly
        let color = QuotaFormat.statusColor(win.status)
        return HStack(spacing: 4) {
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
                .shadow(color: color.opacity(0.55), radius: 2, x: 0, y: 0)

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

    private func pillContextBadge(_ ctx: ContextWindowInfo) -> some View {
        let color = QuotaFormat.statusColor(ctx.status)
        return HStack(spacing: 3) {
            Image(systemName: ctx.compacted ? "sparkles.rectangle.stack" : "circle.dashed")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(color)
            Text(QuotaFormat.shortPercent(ctx.usagePercent))
                .font(.system(size: 11, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .fixedSize()
        }
    }
}

// MARK: - SwiftUI Hover Popover Content (Refined Tabbed Glassmorphic Panel)

struct QuotaPopoverView: View {
    @ObservedObject var store: QuotaStore
    @Environment(\.colorScheme) private var colorScheme
    @Namespace private var tabNamespace
    @State private var hoveredDay: DailyActivityPoint?
    @State private var isQuickStripHovered = false
    @State private var isPinHovered = false

    let onRefresh: () -> Void
    let onCopySync: () -> Void
    let onTogglePin: () -> Void
    let onTabChanged: () -> Void
    let onQuit: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            headerView
            tabBarView
            Divider().opacity(0.45)

            if let snap = store.snapshot {
                Group {
                    switch store.activeTab {
                    case .quota:
                        quotaTabContent(snap)
                    case .session:
                        sessionTabContent(snap.telemetry)
                    case .stats:
                        statsTabContent(snap.telemetry?.usageStats)
                    }
                }
                .padding(.horizontal, 13)
                .padding(.vertical, 12)
            } else {
                emptyStateView
                    .padding(22)
            }

            Divider().opacity(0.45)
            footerView
        }
        .frame(width: 396)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(
                    colorScheme == .dark
                        ? Color(white: 0.11)
                        : Color(white: 0.985)
                )
        )
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(
                    colorScheme == .dark
                        ? Color.white.opacity(0.14)
                        : Color.black.opacity(0.11),
                    lineWidth: 0.9
                )
        )
    }

    // MARK: Header & Tabs

    private var headerView: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 8.5, style: .continuous)
                    .fill(Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.07))
                    .frame(width: 30, height: 30)
                    .overlay(
                        RoundedRectangle(cornerRadius: 8.5, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.7)
                    )

                Image(systemName: "gauge.with.dots.needle.67percent")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(.primary)
            }

            VStack(alignment: .leading, spacing: 2.5) {
                HStack(spacing: 6) {
                    Text("额度与用量")
                        .font(.system(size: 13.5, weight: .bold))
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

                HStack(spacing: 5) {
                    Circle()
                        .fill(quotaFreshDotColor)
                        .frame(width: 5.5, height: 5.5)
                    Text(headerSubtitleText)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            Spacer()

            Button(action: onTogglePin) {
                Image(systemName: store.isPinned ? "pin.fill" : "pin")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(store.isPinned ? Color.accentColor : (isPinHovered ? Color.primary : Color.secondary))
                    .frame(width: 26, height: 26)
                    .background(
                        Circle().fill(
                            store.isPinned
                                ? Color.accentColor.opacity(0.18)
                                : Color.primary.opacity(isPinHovered ? 0.10 : 0.05)
                        )
                    )
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help(store.isPinned ? "取消固定" : "固定弹窗")
            .onHover { hovering in
                withAnimation(.easeOut(duration: 0.12)) { isPinHovered = hovering }
                if hovering { NSCursor.pointingHand.set() } else { NSCursor.arrow.set() }
            }
            .onDisappear { NSCursor.arrow.set() }
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 9)
    }

    private var quotaFreshDotColor: Color {
        guard let age = QuotaFormat.ageSeconds(from: store.snapshot?.fetchedAt, now: store.now) else {
            return .secondary
        }
        if age < 180 { return QuotaFormat.statusColor("healthy") }
        if age < 900 { return QuotaFormat.statusColor("moderate") }
        return Color.secondary
    }

    private var headerSubtitleText: String {
        guard let snap = store.snapshot else { return "尚未同步" }
        let quotaAge = QuotaFormat.relativeAge(from: snap.fetchedAt, now: store.now)
        if let telIso = snap.telemetry?.generatedAt {
            let telAge = QuotaFormat.relativeAge(from: telIso, now: store.now)
            if quotaAge == telAge {
                return "同步于 \(quotaAge)"
            }
            return "额度 \(quotaAge) · 用量 \(telAge)"
        }
        return "额度 \(quotaAge)"
    }

    private var tabBarView: some View {
        HStack(spacing: 3) {
            ForEach(PopoverTab.allCases) { tab in
                let badge = (tab == .session)
                    ? (store.snapshot?.telemetry?.subtasks.runningCount ?? 0)
                    : 0
                TabSegmentButton(
                    tab: tab,
                    isSelected: store.activeTab == tab,
                    badgeCount: badge,
                    namespace: tabNamespace
                ) {
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) {
                        store.activeTab = tab
                    }
                    onTabChanged()
                }
            }
        }
        .padding(3)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.055))
        )
        .padding(.horizontal, 13)
        .padding(.bottom, 10)
    }

    // MARK: Tab 1 — Quota

    private func quotaTabContent(_ snap: QuotaSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(snap.categories) { category in
                categoryCard(category)
            }

            if snap.plan.availablePromptCredits != nil || snap.plan.availableFlowCredits != nil {
                creditsRow(snap.plan)
            }

            if let tel = snap.telemetry {
                quickSessionStrip(tel)
            }

            if !store.hasLiveCredentials,
               let age = QuotaFormat.ageSeconds(from: snap.fetchedAt, now: store.now),
               age >= 120 {
                quotaSyncHintBanner
            }
        }
    }

    private var quotaSyncHintBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: "info.circle")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)
            Text("额度需在对话中执行 /models-remaining 同步")
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button(action: onCopySync) {
                Text(store.copyNotice != nil ? "✓ 已复制" : "复制命令")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(store.copyNotice != nil ? QuotaFormat.statusColor("healthy") : Color.accentColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(
                        Capsule().fill(
                            (store.copyNotice != nil ? QuotaFormat.statusColor("healthy") : Color.accentColor)
                                .opacity(0.14)
                        )
                    )
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .pointingHandCursor()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 8.5, style: .continuous)
                .fill(Color.primary.opacity(colorScheme == .dark ? 0.05 : 0.035))
        )
    }

    private func quickSessionStrip(_ tel: TelemetrySnapshot) -> some View {
        Button {
            withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) {
                store.activeTab = .session
            }
            onTabChanged()
        } label: {
            HStack(spacing: 8) {
                if let conv = tel.currentConversation {
                    HStack(spacing: 4) {
                        Text("📈")
                            .font(.system(size: 10.5))
                        Text(QuotaFormat.compactTokens(conv.totalTokens))
                            .font(.system(size: 11.5, weight: .bold, design: .rounded))
                            .monospacedDigit()
                        Text(QuotaFormat.usd(conv.estimatedCostUsd))
                            .font(.system(size: 10.5, weight: .medium, design: .rounded))
                            .foregroundStyle(.secondary)
                    }

                    Rectangle()
                        .fill(Color.primary.opacity(0.12))
                        .frame(width: 1, height: 11)

                    HStack(spacing: 3.5) {
                        Text("🫧")
                            .font(.system(size: 10.5))
                        Text(String(format: "%.0f%%", conv.context.usagePercent))
                            .font(.system(size: 11.5, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(QuotaFormat.statusColor(conv.context.status))
                        if conv.context.compacted {
                            Text("压×\(conv.context.compactionCount)")
                                .font(.system(size: 9, weight: .bold))
                                .padding(.horizontal, 4)
                                .padding(.vertical, 1)
                                .background(Capsule().fill(Color.purple.opacity(0.16)))
                                .foregroundStyle(.purple)
                        }
                    }

                    Rectangle()
                        .fill(Color.primary.opacity(0.12))
                        .frame(width: 1, height: 11)
                }

                HStack(spacing: 3.5) {
                    Text("🧱")
                        .font(.system(size: 10.5))
                    Text("\(tel.subtasks.runningCount)跑 / \(tel.subtasks.completedCount)完")
                        .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(tel.subtasks.runningCount > 0 ? Color.accentColor : Color.secondary)
                }

                Spacer(minLength: 2)

                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(isQuickStripHovered ? Color.accentColor : Color.secondary.opacity(0.6))
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(
                        colorScheme == .dark
                            ? Color(white: isQuickStripHovered ? 0.19 : 0.155)
                            : Color(white: isQuickStripHovered ? 0.915 : 0.945)
                    )
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(
                        Color.primary.opacity(isQuickStripHovered ? 0.20 : (colorScheme == .dark ? 0.10 : 0.08)),
                        lineWidth: 0.8
                    )
            )
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            withAnimation(.easeOut(duration: 0.12)) { isQuickStripHovered = hovering }
            if hovering { NSCursor.pointingHand.set() } else { NSCursor.arrow.set() }
        }
        .onDisappear { NSCursor.arrow.set() }
    }

    private func categoryCard(_ cat: CategoryQuotaSummary) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: 6.5, style: .continuous)
                        .fill(QuotaFormat.categoryGradient(cat.id))
                        .frame(width: 22, height: 22)
                        .shadow(color: (cat.id == "gemini" ? Color.blue : Color.purple).opacity(0.24), radius: 3, x: 0, y: 1)
                    Image(systemName: QuotaFormat.categorySymbol(cat.id))
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(.white)
                }

                Text(cat.name)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(.primary)

                Spacer()
            }

            VStack(spacing: 10) {
                windowRow(tag: "5H", title: "5 Hours", window: cat.fiveHour)
                Divider().opacity(0.35)
                windowRow(tag: "WK", title: "Weekly", window: cat.weekly)
            }
        }
        .padding(12)
        .background(cardBackground(cornerRadius: 12))
        .overlay(cardBorder(cornerRadius: 12))
    }

    private func windowRow(tag: String, title: String, window: QuotaWindow) -> some View {
        VStack(alignment: .leading, spacing: 6.5) {
            HStack(alignment: .center, spacing: 6) {
                Text(tag)
                    .font(.system(size: 9, weight: .bold, design: .rounded))
                    .padding(.horizontal, 5.5)
                    .padding(.vertical, 2)
                    .background(
                        RoundedRectangle(cornerRadius: 4.5, style: .continuous)
                            .fill(Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.065))
                    )
                    .foregroundStyle(.secondary)

                Text(title)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(.secondary)

                Spacer()

                if window.available {
                    Text(QuotaFormat.percentString(window.remainingPercent))
                        .font(.system(size: 15, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(QuotaFormat.statusColor(window.status))
                } else {
                    Text(window.note ?? "暂无数据")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            }

            SegmentedBlockProgressBar(
                fraction: window.available ? (window.remainingFraction ?? 0) : 0,
                status: window.available ? window.status : "unknown",
                height: 11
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
                creditTile(icon: "bolt.fill", iconColor: .blue, label: "Prompt Credits", value: prompt)
            }
            if let flow = plan.availableFlowCredits {
                creditTile(icon: "wind", iconColor: .teal, label: "Flow Credits", value: flow)
            }
        }
    }

    private func creditTile(icon: String, iconColor: Color, label: String, value: Int) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(iconColor)
            Text(label)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(.secondary)
            Spacer(minLength: 4)
            Text("\(value)")
                .font(.system(size: 12, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.primary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(cardBackground(cornerRadius: 9))
        .overlay(cardBorder(cornerRadius: 9))
    }

    // MARK: Tab 2 — Current Session (📈 当前对话消耗 · 🫧 上下文信息 · 🧱 后台子任务)

    private func sessionTabContent(_ tel: TelemetrySnapshot?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let conv = tel?.currentConversation {
                // 📈 当前对话消耗
                VStack(alignment: .leading, spacing: 9) {
                    HStack(spacing: 6) {
                        Text("📈 当前对话消耗")
                            .font(.system(size: 12.5, weight: .bold))
                        Spacer()
                        HStack(spacing: 4) {
                            Circle()
                                .fill(conv.status == "running" ? Color.accentColor : Color.secondary.opacity(0.45))
                                .frame(width: 6, height: 6)
                            Text(conv.status == "running" ? "运行中" : "空闲")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(conv.status == "running" ? Color.accentColor : Color.secondary)
                        }
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(
                            Capsule().fill(
                                conv.status == "running"
                                    ? Color.accentColor.opacity(0.14)
                                    : Color.primary.opacity(0.06)
                            )
                        )
                    }

                    HStack(spacing: 6) {
                        Text(conv.title)
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(.primary.opacity(0.85))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer(minLength: 4)
                        Text(conv.modelDisplayName)
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color.primary.opacity(0.06)))
                            .lineLimit(1)
                    }

                    HStack(spacing: 7) {
                        kpiTile(
                            label: "会话 Token",
                            value: QuotaFormat.compactTokens(conv.totalTokens),
                            sub: "\(conv.turns) 轮调用"
                        )
                        kpiTile(
                            label: "预估费用",
                            value: QuotaFormat.usd(conv.estimatedCostUsd),
                            sub: "按 API 折算"
                        )
                        kpiTile(
                            label: "回复速度",
                            value: conv.avgTokensPerSec.map { String(format: "%.1f", $0) } ?? "—",
                            sub: conv.latestTokensPerSec.map { String(format: "最新 %.0f t/s", $0) } ?? "tok/s"
                        )
                    }

                    HStack(spacing: 0) {
                        tokenBreakdownCell(label: "输入", value: QuotaFormat.compactTokens(conv.inputTokens))
                        Divider().frame(height: 16).opacity(0.4)
                        tokenBreakdownCell(
                            label: "缓存读取",
                            value: QuotaFormat.compactTokens(conv.cacheReadTokens)
                                + (conv.cacheHitRate.map { String(format: " (%.0f%%)", $0) } ?? "")
                        )
                        Divider().frame(height: 16).opacity(0.4)
                        tokenBreakdownCell(label: "输出", value: QuotaFormat.compactTokens(conv.outputTokens))
                    }
                    .padding(.vertical, 4)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(Color.primary.opacity(colorScheme == .dark ? 0.05 : 0.03))
                    )
                }
                .padding(11)
                .background(cardBackground(cornerRadius: 12))
                .overlay(cardBorder(cornerRadius: 12))

                // 🫧 上下文信息
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Text("🫧 上下文信息")
                            .font(.system(size: 12.5, weight: .bold))
                        Spacer()
                        if conv.context.compacted {
                            HStack(spacing: 3) {
                                Image(systemName: "bolt.fill")
                                    .font(.system(size: 8.5))
                                Text("已自动压缩 ×\(conv.context.compactionCount)")
                                    .font(.system(size: 9.5, weight: .bold))
                            }
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2.5)
                            .background(Capsule().fill(Color.purple.opacity(0.18)))
                            .foregroundStyle(Color.purple)
                        } else {
                            HStack(spacing: 3) {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 8.5, weight: .bold))
                                Text("未压缩")
                                    .font(.system(size: 9.5, weight: .semibold))
                            }
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2.5)
                            .background(Capsule().fill(QuotaFormat.statusColor("healthy").opacity(0.16)))
                            .foregroundStyle(QuotaFormat.statusColor("healthy"))
                        }
                    }

                    HStack(alignment: .firstTextBaseline) {
                        Text("窗口占用比例")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(String(format: "%.1f%%", conv.context.usagePercent))
                            .font(.system(size: 14.5, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(QuotaFormat.statusColor(conv.context.status))
                    }

                    SegmentedBlockProgressBar(
                        fraction: conv.context.usagePercent / 100.0,
                        status: conv.context.status,
                        height: 11
                    )

                    HStack {
                        Text("已用 \(QuotaFormat.compactTokens(conv.context.usedTokens)) / \(QuotaFormat.compactTokens(conv.context.windowLimitTokens))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(String(format: "剩余 %.1f%%", max(0, 100 - conv.context.usagePercent)))
                            .font(.system(size: 10))
                            .foregroundStyle(.tertiary)
                    }
                }
                .padding(11)
                .background(cardBackground(cornerRadius: 12))
                .overlay(cardBorder(cornerRadius: 12))
            } else {
                Text("暂未读取到当前对话数据")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 14)
            }

            // 🧱 后台子任务
            if let sub = tel?.subtasks {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("🧱 后台子任务")
                            .font(.system(size: 12.5, weight: .bold))
                        Spacer()
                        Text("当前对话共 \(sub.totalCount) 个")
                            .font(.system(size: 10))
                            .foregroundStyle(.secondary)
                    }

                    HStack(spacing: 8) {
                        subtaskCounterTile(
                            title: "运行中",
                            count: sub.runningCount,
                            sub: "全局在跑 \(sub.globalRunningCount)",
                            accent: sub.runningCount > 0 ? Color.accentColor : Color.secondary,
                            highlight: sub.runningCount > 0
                        )
                        subtaskCounterTile(
                            title: "已完成",
                            count: sub.completedCount,
                            sub: sub.killedCount > 0 ? "已终止 \(sub.killedCount)" : "全局完成 \(sub.globalCompletedCount)",
                            accent: QuotaFormat.statusColor("healthy"),
                            highlight: false
                        )
                    }

                    if !sub.items.isEmpty {
                        VStack(spacing: 4.5) {
                            ForEach(sub.items.prefix(4)) { item in
                                HStack(spacing: 6) {
                                    Circle()
                                        .fill(
                                            item.status == "running"
                                                ? Color.accentColor
                                                : item.status == "killed"
                                                    ? QuotaFormat.statusColor("exhausted")
                                                    : QuotaFormat.statusColor("healthy")
                                        )
                                        .frame(width: 6, height: 6)
                                    Text(item.agentName)
                                        .font(.system(size: 9.5, weight: .semibold, design: .rounded))
                                        .padding(.horizontal, 5.5)
                                        .padding(.vertical, 1.5)
                                        .background(RoundedRectangle(cornerRadius: 4.5).fill(Color.primary.opacity(0.07)))
                                        .foregroundStyle(.secondary)
                                    Text(item.title)
                                        .font(.system(size: 10.5))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                    Spacer(minLength: 4)
                                    Text("\(item.stepCount)步")
                                        .font(.system(size: 9.5, design: .monospaced))
                                        .foregroundStyle(.tertiary)
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4.5)
                                .background(
                                    RoundedRectangle(cornerRadius: 6.5, style: .continuous)
                                        .fill(Color.primary.opacity(colorScheme == .dark ? 0.06 : 0.035))
                                )
                            }
                        }
                    }
                }
                .padding(11)
                .background(cardBackground(cornerRadius: 12))
                .overlay(cardBorder(cornerRadius: 12))
            }
        }
    }

    // MARK: Tab 3 — Personal Usage Stats (📊 个人用量统计)

    private func statsTabContent(_ stats: PersonalUsageStats?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let stats {
                // 2x2 KPI Grid
                VStack(spacing: 7) {
                    HStack(spacing: 7) {
                        kpiTile(
                            label: "今日消耗",
                            value: QuotaFormat.compactTokens(stats.today.totalTokens),
                            sub: "\(QuotaFormat.usd(stats.today.estimatedCostUsd)) · \(stats.today.conversations) 个对话"
                        )
                        kpiTile(
                            label: "近 30 天活跃",
                            value: "\(stats.last30Days.activeDays) / 30 天",
                            sub: "连活 \(stats.last30Days.currentStreakDays) 天 · \(stats.last30Days.totalConversations) 对话"
                        )
                    }
                    HStack(spacing: 7) {
                        kpiTile(
                            label: "近 30 天总计",
                            value: QuotaFormat.compactTokens(stats.last30Days.totalTokens),
                            sub: "预估 \(QuotaFormat.usd(stats.last30Days.estimatedCostUsd)) · \(stats.last30Days.totalTurns) 轮"
                        )
                        kpiTile(
                            label: "最常用模型",
                            value: stats.mostUsedModel?.displayName ?? "—",
                            sub: stats.mostUsedModel.map { String(format: "占比 %.1f%% · %d 轮", $0.sharePercent, $0.turns) } ?? "暂无数据",
                            compactValue: true
                        )
                    }
                }

                // 30-day interactive activity heatmap
                VStack(alignment: .leading, spacing: 7) {
                    HStack {
                        Text("📊 近 30 天活跃情况")
                            .font(.system(size: 11.5, weight: .bold))
                        Spacer()
                        if let day = hoveredDay {
                            Text("\(day.date.suffix(5)) · \(QuotaFormat.compactTokens(day.totalTokens)) · \(QuotaFormat.usd(day.estimatedCostUsd))")
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Color.accentColor)
                        } else {
                            Text("悬停方块查看当日详情")
                                .font(.system(size: 9.5))
                                .foregroundStyle(.tertiary)
                        }
                    }

                    HStack(spacing: 2.5) {
                        ForEach(stats.last30Days.daily) { day in
                            let isHighlighted = hoveredDay?.id == day.id
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(QuotaFormat.heatColor(day.level, dark: colorScheme == .dark))
                                .frame(height: 20)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                        .strokeBorder(isHighlighted ? Color.primary.opacity(0.65) : Color.clear, lineWidth: 1)
                                )
                                .scaleEffect(y: isHighlighted ? 1.12 : 1.0)
                                .onHover { hovering in
                                    withAnimation(.easeOut(duration: 0.1)) {
                                        hoveredDay = hovering ? day : (hoveredDay?.id == day.id ? nil : hoveredDay)
                                    }
                                }
                        }
                    }

                    HStack {
                        Text(String(stats.last30Days.daily.first?.date.suffix(5) ?? ""))
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(.tertiary)
                        Spacer()
                        HStack(spacing: 2.5) {
                            Text("少").font(.system(size: 9)).foregroundStyle(.tertiary)
                            ForEach(0..<5, id: \.self) { lvl in
                                RoundedRectangle(cornerRadius: 1.5)
                                    .fill(QuotaFormat.heatColor(lvl, dark: colorScheme == .dark))
                                    .frame(width: 7.5, height: 7.5)
                            }
                            Text("多").font(.system(size: 9)).foregroundStyle(.tertiary)
                        }
                        Spacer()
                        Text("今天")
                            .font(.system(size: 9.5))
                            .foregroundStyle(.tertiary)
                    }
                }
                .padding(11)
                .background(cardBackground(cornerRadius: 12))
                .overlay(cardBorder(cornerRadius: 12))

                // Most used models
                VStack(alignment: .leading, spacing: 7) {
                    Text("常用模型分布")
                        .font(.system(size: 11.5, weight: .bold))

                    ForEach(stats.topModels.prefix(3)) { m in
                        VStack(alignment: .leading, spacing: 3.5) {
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(m.category == "gemini" ? Color.blue : Color.purple)
                                    .frame(width: 5.5, height: 5.5)
                                Text(m.displayName)
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .lineLimit(1)
                                Spacer()
                                Text(String(format: "%.1f%%", m.sharePercent))
                                    .font(.system(size: 10.5, weight: .bold, design: .rounded))
                                    .monospacedDigit()
                                Text("· \(QuotaFormat.compactTokens(m.totalTokens))")
                                    .font(.system(size: 10))
                                    .foregroundStyle(.secondary)
                            }
                            GeometryReader { geo in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Color.primary.opacity(0.08))
                                    Capsule()
                                        .fill(QuotaFormat.categoryGradient(m.category))
                                        .frame(width: max(4, geo.size.width * min(1, m.sharePercent / 100.0)))
                                }
                            }
                            .frame(height: 4.5)
                        }
                    }
                }
                .padding(11)
                .background(cardBackground(cornerRadius: 12))
                .overlay(cardBorder(cornerRadius: 12))

                // Top quota-consuming conversations
                VStack(alignment: .leading, spacing: 7) {
                    Text("最花额度的对话 Top 4")
                        .font(.system(size: 11.5, weight: .bold))

                    ForEach(Array(stats.topConversations.prefix(4).enumerated()), id: \.element.id) { idx, c in
                        HStack(spacing: 7) {
                            Text("#\(idx + 1)")
                                .font(.system(size: 9.5, weight: .bold, design: .rounded))
                                .foregroundStyle(QuotaFormat.rankBadgeColor(idx))
                                .frame(width: 22, height: 18)
                                .background(
                                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                                        .fill(QuotaFormat.rankBadgeColor(idx).opacity(0.14))
                                )

                            VStack(alignment: .leading, spacing: 1.5) {
                                Text(c.title)
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                                Text("\(QuotaFormat.compactTokens(c.totalTokens)) tok · \(c.turns)轮\(c.compactionCount > 0 ? " · 压缩×\(c.compactionCount)" : "")")
                                    .font(.system(size: 9.5))
                                    .foregroundStyle(.tertiary)
                            }
                            Spacer(minLength: 4)
                            Text(QuotaFormat.usd(c.estimatedCostUsd))
                                .font(.system(size: 11.5, weight: .bold, design: .rounded))
                                .monospacedDigit()
                        }
                        if idx < min(3, stats.topConversations.count - 1) {
                            Divider().opacity(0.32)
                        }
                    }
                }
                .padding(11)
                .background(cardBackground(cornerRadius: 12))
                .overlay(cardBorder(cornerRadius: 12))
            } else {
                Text("暂无个人用量统计数据")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 16)
            }
        }
    }

    // MARK: Shared Subcomponents

    private func kpiTile(label: String, value: String, sub: String, compactValue: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2.5) {
            Text(label)
                .font(.system(size: 9.5, weight: .medium))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: compactValue ? 11.5 : 14.5, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
            Text(sub)
                .font(.system(size: 9.5))
                .foregroundStyle(.tertiary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 9)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 8.5, style: .continuous)
                .fill(Color.primary.opacity(colorScheme == .dark ? 0.065 : 0.04))
        )
    }

    private func tokenBreakdownCell(label: String, value: String) -> some View {
        VStack(spacing: 1) {
            Text(label)
                .font(.system(size: 9))
                .foregroundStyle(.tertiary)
            Text(value)
                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
    }

    private func subtaskCounterTile(title: String, count: Int, sub: String, accent: Color, highlight: Bool) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text(sub)
                    .font(.system(size: 9.5))
                    .foregroundStyle(.tertiary)
            }
            Spacer()
            Text("\(count)")
                .font(.system(size: 19, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(accent)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(highlight ? accent.opacity(0.11) : Color.primary.opacity(colorScheme == .dark ? 0.065 : 0.04))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(highlight ? accent.opacity(0.28) : Color.clear, lineWidth: 0.7)
        )
    }

    private func cardBackground(cornerRadius: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            .fill(
                colorScheme == .dark
                    ? Color(white: 0.155)
                    : Color(white: 0.945)
            )
    }

    private func cardBorder(cornerRadius: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            .strokeBorder(Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.08), lineWidth: 0.75)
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
        HStack(spacing: 7) {
            PillFooterButton(
                icon: store.refreshNotice != nil ? "checkmark" : "arrow.clockwise",
                title: store.isRefreshing ? "刷新中…" : (store.refreshNotice ?? (store.hasLiveCredentials ? "刷新" : "刷新用量")),
                isSpinning: store.isRefreshing,
                accentColor: store.refreshNotice != nil ? QuotaFormat.statusColor("healthy") : nil,
                isDestructive: false,
                isDisabled: store.isRefreshing,
                helpText: store.hasLiveCredentials
                    ? "刷新实时额度与本地用量统计"
                    : "立即刷新当前对话消耗、上下文、子任务与个人用量统计",
                action: onRefresh
            )

            if !store.hasLiveCredentials {
                PillFooterButton(
                    icon: store.copyNotice != nil ? "checkmark" : "doc.on.doc",
                    title: store.copyNotice ?? "同步额度",
                    isSpinning: false,
                    accentColor: store.copyNotice != nil ? QuotaFormat.statusColor("healthy") : Color.accentColor,
                    isDestructive: false,
                    isDisabled: false,
                    helpText: "复制 /models-remaining 命令，在 Antigravity 对话框粘贴发送即可拉取实时模型额度",
                    action: onCopySync
                )
            }

            Spacer()

            PillFooterButton(
                icon: nil,
                title: "退出",
                isSpinning: false,
                accentColor: nil,
                isDestructive: true,
                isDisabled: false,
                helpText: "退出顶部悬浮小组件",
                action: onQuit
            )
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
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

final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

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
    private static let rightInsetKey = "overlayRightInsetV2"
    private static let topInsetKey = "overlayTopInset"
    private static let defaultRightInset: CGFloat = 320
    private static let defaultTopInset: CGFloat = 7

    private var pillPanel: FloatingQuotaPanel!
    private var pillHosting: NSHostingController<QuotaPillView>!
    private var popupPanel: FloatingQuotaPanel!
    private var popupHostingView: FirstMouseHostingView<QuotaPopoverView>!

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

        let container = PillInteractiveView(frame: NSRect(x: 0, y: 0, width: 176, height: 28))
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
            contentRect: NSRect(x: 0, y: 0, width: 176, height: 28),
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
            onRefresh: { [weak self] in
                self?.store.manualRefresh()
            },
            onCopySync: { [weak self] in
                self?.store.copyQuotaSyncCommand()
            },
            onTogglePin: { [weak self] in self?.handlePillClick() },
            onTabChanged: { [weak self] in
                DispatchQueue.main.async {
                    self?.repositionPopup()
                }
            },
            onQuit: { NSApp.terminate(nil) }
        )
        popupHostingView = FirstMouseHostingView(rootView: rootView)
        popupHostingView.autoresizingMask = [.width, .height]

        popupPanel = FloatingQuotaPanel(
            contentRect: NSRect(x: 0, y: 0, width: 396, height: 350),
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
        popupPanel.contentView = popupHostingView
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
        let pillWidth = max(92, ceil(fitting.width) + 6)
        let pillHeight: CGFloat = 30

        let clampedRight = min(max(rightInset, 8), max(8, agyFrame.width - pillWidth - 160))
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
        rightInset = min(max(rightInset - dx, 8), max(8, agyFrame.width - pillW - 160))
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
        popupHostingView.layoutSubtreeIfNeeded()
        let fitting = popupHostingView.fittingSize
        let panelWidth = max(396, fitting.width)
        let panelHeight = max(210, fitting.height)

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
        let refreshItem = NSMenuItem(title: "刷新本地用量", action: #selector(menuRefresh), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)

        let copyItem = NSMenuItem(title: "复制 /models-remaining 同步实时额度", action: #selector(menuCopySync), keyEquivalent: "")
        copyItem.target = self
        menu.addItem(copyItem)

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

    @objc private func menuRefresh() { store.manualRefresh() }
    @objc private func menuCopySync() { store.copyQuotaSyncCommand() }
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
