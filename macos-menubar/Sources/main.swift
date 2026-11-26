import AppKit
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

// MARK: - Formatting Helpers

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
        if diff < 60 { return "\(diff)秒前同步" }
        let mins = diff / 60
        if mins < 60 { return "\(mins)分钟前同步" }
        let hours = mins / 60
        return "\(hours)小时前同步"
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
            return Color(nsColor: .systemGreen)
        case "moderate":
            return Color(nsColor: .systemYellow)
        case "low":
            return Color(nsColor: .systemOrange)
        case "exhausted":
            return Color(nsColor: .systemRed)
        default:
            return Color.secondary
        }
    }
}

// MARK: - Store (event-driven kqueue file watcher — 0% idle CPU)

@MainActor
final class QuotaStore: ObservableObject {
    @Published var snapshot: QuotaSnapshot?
    @Published var lastError: String?
    @Published var now: Date = Date()
    @Published var isPinned: Bool = false

    let cacheDirURL: URL
    let cacheURL: URL
    private var lastModifiedDate: Date?
    private var dirWatcher: DispatchSourceFileSystemObject?
    private var dirFD: Int32 = -1
    private var fallbackTimer: Timer?
    private var tickTimer: Timer?
    var onStatusBarNeedsUpdate: (() -> Void)?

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
            // Directory doesn't exist yet; check lazily every 30s until created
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

        self.dirFD = fd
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
                onStatusBarNeedsUpdate?()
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
                onStatusBarNeedsUpdate?()
                return
            }
            self.lastModifiedDate = modDate
            self.snapshot = snap
            self.lastError = nil
            self.now = Date()
            onStatusBarNeedsUpdate?()
        } catch {
            self.lastError = "读取配额快照失败：\(error.localizedDescription)"
            onStatusBarNeedsUpdate?()
        }
    }

    var menuBarTitle: String {
        guard let snap = snapshot, !snap.categories.isEmpty else {
            return "--%"
        }
        return snap.categories
            .map { cat in
                let pct = cat.fiveHour.available ? cat.fiveHour.remainingPercent : cat.weekly.remainingPercent
                return "\(cat.shortLabel) \(QuotaFormat.shortPercent(pct))"
            }
            .joined(separator: " · ")
    }

    var menuBarSymbolName: String {
        guard let snap = snapshot, let lowest = snap.stats.lowestRemainingPercent else {
            return "gauge.with.dots.needle.0percent"
        }
        if lowest >= 67 { return "gauge.with.dots.needle.67percent" }
        if lowest >= 33 { return "gauge.with.dots.needle.50percent" }
        if lowest > 0 { return "gauge.with.dots.needle.33percent" }
        return "gauge.with.dots.needle.0percent"
    }
}

// MARK: - SwiftUI Popover View

struct QuotaPopoverView: View {
    @ObservedObject var store: QuotaStore
    let onRefresh: () -> Void
    let onQuit: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            headerView
            Divider()

            if let snap = store.snapshot {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(snap.categories) { category in
                        categoryCard(category)
                    }

                    if snap.plan.availablePromptCredits != nil || snap.plan.availableFlowCredits != nil {
                        creditsStrip(snap.plan)
                    }
                }
                .padding(12)
            } else {
                emptyStateView
                    .padding(18)
            }

            Divider()
            footerView
        }
        .frame(width: 320)
        .background(.regularMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 1)
        )
    }

    private var headerView: some View {
        HStack(spacing: 8) {
            Image(systemName: store.menuBarSymbolName)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(.tint)

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text("Models Remaining")
                        .font(.system(size: 13, weight: .semibold))
                    if let tier = store.snapshot?.plan.tierName ?? store.snapshot?.plan.planName {
                        Text(tier)
                            .font(.system(size: 10, weight: .medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color.accentColor.opacity(0.14))
                            .foregroundStyle(Color.accentColor)
                            .clipShape(Capsule())
                    }
                }
                Text(QuotaFormat.relativeAge(from: store.snapshot?.fetchedAt, now: store.now))
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
            }

            Spacer()

            if store.isPinned {
                Image(systemName: "pin.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Color.accentColor)
                    .help("已固定（再次点击顶部图标取消）")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
    }

    private func categoryCard(_ cat: CategoryQuotaSummary) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(cat.name)
                .font(.system(size: 13, weight: .bold))
            windowRow(title: "5 Hours", window: cat.fiveHour)
            windowRow(title: "Weekly", window: cat.weekly)
        }
        .padding(10)
        .background(Color(nsColor: .controlBackgroundColor).opacity(0.75))
        .overlay(
            RoundedRectangle(cornerRadius: 9)
                .stroke(Color(nsColor: .separatorColor).opacity(0.45), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 9))
    }

    private func windowRow(title: String, window: QuotaWindow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                HStack(spacing: 5) {
                    Circle()
                        .fill(window.available ? QuotaFormat.statusColor(window.status) : Color.secondary.opacity(0.45))
                        .frame(width: 6, height: 6)
                    Text(title)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }

                Spacer()

                if window.available {
                    Text(QuotaFormat.percentString(window.remainingPercent))
                        .font(.system(size: 13.5, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(QuotaFormat.statusColor(window.status))
                } else {
                    Text(window.note ?? "暂无数据")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                }
            }

            ProgressBarView(
                fraction: window.available ? (window.remainingFraction ?? 0) : 0,
                color: window.available ? QuotaFormat.statusColor(window.status) : Color.secondary.opacity(0.25),
                height: 5
            )

            if window.available {
                HStack {
                    if let resetTime = window.resetTime, !resetTime.isEmpty {
                        Text("重置 \(QuotaFormat.countdown(to: resetTime, now: store.now))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                    } else if (window.remainingPercent ?? 0) >= 99.9 {
                        Text("满额（未使用）")
                            .font(.system(size: 10.5))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    let local = QuotaFormat.localTime(window.resetTime)
                    if !local.isEmpty {
                        Text(local)
                            .font(.system(size: 10.5))
                            .foregroundStyle(.tertiary)
                    }
                }
            }
        }
    }

    private func creditsStrip(_ plan: PlanCreditsSummary) -> some View {
        HStack(spacing: 8) {
            if let prompt = plan.availablePromptCredits {
                creditBadge(label: "Prompt", value: prompt)
            }
            if let flow = plan.availableFlowCredits {
                creditBadge(label: "Flow", value: flow)
            }
            Spacer(minLength: 0)
        }
    }

    private func creditBadge(label: String, value: Int) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .font(.system(size: 10.5))
                .foregroundStyle(.secondary)
            Text("\(value)")
                .font(.system(size: 11, weight: .semibold, design: .rounded))
                .monospacedDigit()
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(Color(nsColor: .controlBackgroundColor).opacity(0.65))
        .overlay(
            RoundedRectangle(cornerRadius: 6)
                .stroke(Color(nsColor: .separatorColor).opacity(0.4), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    private var emptyStateView: some View {
        VStack(spacing: 8) {
            Image(systemName: "tray")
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
        HStack {
            Button(action: onRefresh) {
                Label("刷新", systemImage: "arrow.clockwise")
                    .font(.system(size: 11))
            }
            .buttonStyle(.borderless)

            Spacer()

            Text("移出自动关闭")
                .font(.system(size: 10.5))
                .foregroundStyle(.tertiary)

            Spacer()

            Button("退出", action: onQuit)
                .buttonStyle(.borderless)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
    }
}

struct ProgressBarView: View {
    let fraction: Double
    let color: Color
    let height: CGFloat

    var body: some View {
        GeometryReader { geo in
            let clamped = max(0, min(1, fraction))
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.secondary.opacity(0.18))
                Capsule()
                    .fill(color)
                    .frame(width: max(clamped > 0 ? height : 0, geo.size.width * clamped))
            }
        }
        .frame(height: height)
    }
}

// MARK: - Hover Tracking Overlay for Status Bar Button

final class StatusHoverView: NSView {
    var onMouseEntered: (() -> Void)?
    var onMouseExited: (() -> Void)?
    private var trackingArea: NSTrackingArea?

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

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func mouseEntered(with event: NSEvent) { onMouseEntered?() }
    override func mouseExited(with event: NSEvent) { onMouseExited?() }
}

// MARK: - Floating Panel (anchored cleanly below the macOS menu bar)

final class FloatingQuotaPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// MARK: - App Delegate

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var panel: FloatingQuotaPanel!
    private var hostingController: NSHostingController<QuotaPopoverView>!
    private let store = QuotaStore()
    private var hoverPollTimer: Timer?
    private var outsideSince: Date?
    private var globalClickMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        configureStatusButton()
        configurePanel()

        store.onStatusBarNeedsUpdate = { [weak self] in
            self?.updateStatusButtonAppearance()
            if self?.panel.isVisible == true {
                self?.repositionPanel()
            }
        }
        updateStatusButtonAppearance()
    }

    private func configureStatusButton() {
        guard let button = statusItem.button else { return }
        button.imagePosition = .imageLeading
        button.target = self
        button.action = #selector(statusButtonClicked(_:))
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        button.toolTip = "Antigravity Models Limit Remaining（悬停查看，点击固定）"

        let overlay = StatusHoverView(frame: button.bounds)
        overlay.autoresizingMask = [.width, .height]
        overlay.onMouseEntered = { [weak self] in
            Task { @MainActor in self?.handleHoverEnter() }
        }
        overlay.onMouseExited = { [weak self] in
            Task { @MainActor in self?.scheduleHoverPollIfNeeded() }
        }
        button.addSubview(overlay)
    }

    private func configurePanel() {
        let rootView = QuotaPopoverView(
            store: store,
            onRefresh: { [weak self] in self?.store.reloadIfNeeded(force: true) },
            onQuit: { NSApp.terminate(nil) }
        )
        hostingController = NSHostingController(rootView: rootView)

        panel = FloatingQuotaPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 260),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.level = .popUpMenu
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isMovable = false
        panel.contentViewController = hostingController
    }

    private func updateStatusButtonAppearance() {
        guard let button = statusItem.button else { return }
        let config = NSImage.SymbolConfiguration(pointSize: 13, weight: .medium)
        let img = NSImage(systemSymbolName: store.menuBarSymbolName, accessibilityDescription: "Models Remaining")?
            .withSymbolConfiguration(config)
        img?.isTemplate = true
        button.image = img
        button.title = " \(store.menuBarTitle)"
        button.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    }

    private func statusButtonScreenRect() -> NSRect? {
        guard let button = statusItem.button, let btnWin = button.window else { return nil }
        return btnWin.convertToScreen(button.convert(button.bounds, to: nil))
    }

    private func repositionPanel() {
        guard let btnRect = statusButtonScreenRect() else { return }
        hostingController.view.layoutSubtreeIfNeeded()
        let fitting = hostingController.view.fittingSize
        let panelWidth = max(320, fitting.width)
        let panelHeight = max(160, fitting.height)

        let screen = statusItem.button?.window?.screen ?? NSScreen.main
        let visibleFrame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let gapBelowBar: CGFloat = 6
        let topY = min(btnRect.minY, visibleFrame.maxY) - gapBelowBar
        let originY = topY - panelHeight

        let margin: CGFloat = 8
        let idealX = btnRect.midX - panelWidth / 2
        let originX = min(max(idealX, visibleFrame.minX + margin), visibleFrame.maxX - panelWidth - margin)

        let targetFrame = NSRect(x: originX, y: originY, width: panelWidth, height: panelHeight)
        if panel.frame != targetFrame {
            panel.setFrame(targetFrame, display: true)
        }
    }

    @objc private func statusButtonClicked(_ sender: Any?) {
        if let event = NSApp.currentEvent, event.type == .rightMouseUp {
            showContextMenu()
            return
        }

        if panel.isVisible && store.isPinned {
            store.isPinned = false
            closePanel()
        } else if panel.isVisible {
            store.isPinned = true
            stopHoverPoll()
            installOutsideClickMonitor()
        } else {
            store.isPinned = true
            openPanel()
            installOutsideClickMonitor()
        }
    }

    private func showContextMenu() {
        let menu = NSMenu()
        let refreshItem = NSMenuItem(title: "刷新额度", action: #selector(menuRefresh), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)
        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "退出 Models Remaining", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    @objc private func menuRefresh() { store.reloadIfNeeded(force: true) }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    private func handleHoverEnter() {
        outsideSince = nil
        if !panel.isVisible {
            store.isPinned = false
            openPanel()
        }
        scheduleHoverPollIfNeeded()
    }

    private func openPanel() {
        store.setPopoverVisible(true)
        repositionPanel()
        if !panel.isVisible {
            panel.alphaValue = 0
            panel.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.12
                panel.animator().alphaValue = 1
            }
        }
        if !store.isPinned {
            scheduleHoverPollIfNeeded()
        }
    }

    private func closePanel() {
        stopHoverPoll()
        removeOutsideClickMonitor()
        store.isPinned = false
        store.setPopoverVisible(false)
        if panel.isVisible {
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.1
                panel.animator().alphaValue = 0
            }, completionHandler: { [weak self] in
                Task { @MainActor in
                    self?.panel.orderOut(nil)
                    self?.panel.alphaValue = 1
                }
            })
        }
    }

    private func installOutsideClickMonitor() {
        removeOutsideClickMonitor()
        globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.panel.isVisible, self.store.isPinned else { return }
                let mouse = NSEvent.mouseLocation
                let inPanel = self.panel.frame.contains(mouse)
                let inButton = self.statusButtonScreenRect()?.contains(mouse) ?? false
                if !inPanel && !inButton {
                    self.closePanel()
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
        guard panel.isVisible, !store.isPinned else {
            stopHoverPoll()
            return
        }

        let mouse = NSEvent.mouseLocation
        var inside = false

        if var btnRect = statusButtonScreenRect() {
            let bridgeBottom = min(btnRect.minY, panel.frame.maxY)
            btnRect = NSRect(
                x: btnRect.minX - 8,
                y: bridgeBottom,
                width: btnRect.width + 16,
                height: btnRect.maxY - bridgeBottom + 4
            )
            if btnRect.contains(mouse) { inside = true }
        }

        if !inside && panel.frame.insetBy(dx: -6, dy: -6).contains(mouse) {
            inside = true
        }

        if inside {
            outsideSince = nil
        } else if let started = outsideSince {
            if Date().timeIntervalSince(started) >= 0.16 {
                closePanel()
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
