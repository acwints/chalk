import AVFoundation
import AppKit
import CoreGraphics
import ChalkCore
import SwiftUI

/// One recording at a time: a click-through drawing canvas over the display, a HUD pill (left out of the
/// video), the webcam bubble and the screen recorder. `RecordingLifecycle` decides what happens on each
/// user action and capture result; this class carries out its effects.
/// - Hold Shift to draw freehand or Shift and Command to draw a rectangle, then move the pointer.
/// - Press Option, Shift, and D to toggle click-and-drag drawing.
/// - Stopping writes the recording folder (see `RecordingStore`) and copies the `.mp4` to the clipboard.
@MainActor
final class RecordingSession {
    var onActiveChanged: ((Bool) -> Void)?
    var onPermissionRequired: (() -> Void)?
    let store = RecordingStore()

    var isActive: Bool { lifecycle.isActive }
    var isDrawModeLocked: Bool { state?.drawModeLocked ?? false }

    private var lifecycle = RecordingLifecycle()
    private struct Take {
        var folder: URL
        var startedAt: Date
        var source: (app: String, bundleID: String, title: String)?
        var result: FinishedRecording?
    }
    private var takes: [UUID: Take] = [:]
    private var lastSavedDuration: Double = 0

    private let recorder = ScreenRecorder()
    private let camera = CameraBubble()
    private var canvasPanel: LiveOverlayPanel?
    private var hudPanel: LiveOverlayPanel?
    private weak var canvasView: AnnotatorCanvasView?
    private var state: AnnotatorState?

    private var elapsedTimer: Timer?
    private var recordingStartedAt: Date?
    private var pointerTimer: Timer?
    private var pointerStartPoint: CGPoint?

    private var toastPanel: NSPanel?
    private var toastHideWork: DispatchWorkItem?

    init() {
        recorder.onCaptionError = { [weak self] message in self?.showToast(message) }
        recorder.onStreamStopped = { [weak self] in
            guard let self, let id = self.lifecycle.currentID else { return }
            self.send(.streamStopped(id))
        }
    }

    /// Starts a recording, or stops the one in progress.
    func toggle() {
        if lifecycle.phase == .idle, !CGPreflightScreenCaptureAccess() {
            CGRequestScreenCaptureAccess()
            onPermissionRequired?()
            return
        }
        send(.userToggle(newID: UUID()))
    }

    /// Stops the recording in progress and saves it.
    func finish() { send(.userStop) }

    /// Discards the recording in progress without saving or copying anything.
    func cancel() { send(.userDiscard) }

    func toggleDrawMode() {
        guard let state else { return }
        canvasView?.endPointerStroke()
        pointerStartPoint = nil
        state.pointerDrawingKind = nil
        state.drawModeLocked.toggle()
    }

    // MARK: - Lifecycle effects

    private func send(_ event: RecordingLifecycle.Event) {
        for effect in lifecycle.handle(event) { perform(effect) }
    }

    private func perform(_ effect: RecordingLifecycle.Effect) {
        switch effect {
        case .startCapture(let id):
            beginCapture(id)
        case .stopCapture(let id):
            takes[id]?.source = Self.frontWindow()
            Task { [weak self] in
                guard let self else { return }
                let result = await self.recorder.stop()
                self.takes[id]?.result = result
                self.send(.finished(id, saved: result != nil))
            }
        case .discardCapture:
            recorder.discard()
        case .writeOutputs(let id):
            writeOutputs(id)
        case .deleteFolder(let id):
            guard let take = takes.removeValue(forKey: id) else { return }
            // The recorder deletes its partial video asynchronously; give it a moment before removing the folder.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { try? FileManager.default.removeItem(at: take.folder) }
        case .teardownUI(let keepCamera):
            teardown(keepCamera: keepCamera)
        case .hideCamera:
            camera.hide()
        case .showToast(let toast):
            switch toast {
            case .tooShort: showToast("Recording too short — nothing saved")
            case .startFailed: showToast("Could not start screen recording — check Screen Recording permission")
            case .streamEnded: showToast("Screen sharing stopped — saving the recording")
            case .saved:
                let secs = max(1, Int(lastSavedDuration.rounded()))
                showToast(String(format: "Video copied (%d:%02d) — ⌘V to paste", secs / 60, secs % 60))
            }
        }
    }

    private func beginCapture(_ id: UUID) {
        let mouse = NSEvent.mouseLocation
        let now = Date()
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) ?? NSScreen.main ?? NSScreen.screens.first,
              let folder = try? store.makeFolder(date: now) else {
            send(.captureFailed(id))
            return
        }
        takes[id] = Take(folder: folder, startedAt: now)
        let displayFrame = screen.frame
        let visibleFrame = displayFrame.intersection(screen.visibleFrame)
        let captureFrame = visibleFrame.isEmpty ? displayFrame : visibleFrame
        showRecordingUI(on: screen, canvasFrame: captureFrame)

        // Leave only the HUD pill and toast out of the video; strokes, captions and the camera bubble are recorded.
        let excludedIDs = Set(
            [hudPanel?.windowNumber, toastPanel?.windowNumber]
                .compactMap { $0 }
                .filter { $0 > 0 }
                .map { CGWindowID($0) }
        )
        let displayID = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
        let scale = screen.backingScaleFactor
        let cfg = Config.load()
        let videoURL = folder.appendingPathComponent(RecordingStore.videoName)
        let cameraLevel = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 9)

        Task { [weak self] in
            guard let self else { return }
            // Camera, captions and screen capture start together rather than one after another.
            async let cameraShown: Bool = cfg.camera
                ? self.camera.show(on: screen, level: cameraLevel, backdrop: cfg.blackBackground,
                                   studioLight: cfg.studioLight, logoPath: cfg.logoPath)
                : true
            let started = await self.recorder.start(
                outputURL: videoURL,
                showCaptions: cfg.liveCaptions,
                displayID: displayID,
                displayFrame: displayFrame,
                captureFrame: captureFrame,
                backingScale: scale,
                excludedWindowIDs: excludedIDs
            )
            let shown = await cameraShown
            self.send(started ? .captureStarted(id) : .captureFailed(id))
            if self.lifecycle.phase == .recording(id) {
                if !shown { self.showToast("Camera unavailable — check Camera permission in System Settings") }
                self.state?.micAuthorized = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
            } else {
                // The user stopped or discarded while the camera was still opening.
                self.camera.hide()
            }
        }
    }

    private func writeOutputs(_ id: UUID) {
        guard let take = takes.removeValue(forKey: id), let recorded = take.result else { return }
        let source = take.source ?? ("Screen", "", "")
        let info = RecordingInfo(
            createdAt: take.startedAt,
            durationSeconds: recorded.durationSeconds,
            sourceApp: source.app,
            sourceBundleID: source.bundleID,
            sourceWindowTitle: source.title,
            transcript: recorded.transcript
        )
        do {
            try store.finish(folder: take.folder, info: info, contactSheetJPEG: recorded.contactSheetJPEG)
        } catch {
            Log.write("session: could not write recording files: \(error)")
        }
        store.prune()

        let pb = NSPasteboard.general
        pb.clearContents()
        pb.writeObjects([recorded.videoURL as NSURL])
        lastSavedDuration = recorded.durationSeconds
    }

    private func showRecordingUI(on screen: NSScreen, canvasFrame: CGRect) {
        recordingStartedAt = Date()

        let st = AnnotatorState()
        st.micAuthorized = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        st.onInteractivityChanged = { [weak self] in
            self?.syncCanvasInteractivity()
        }
        state = st

        // Transparent click-through canvas covering the captured area (above popup menus). It is recorded, so
        // strokes appear in the video.
        let canvasWin = LiveOverlayPanel(
            contentRect: canvasFrame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        canvasWin.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 10)
        canvasWin.isOpaque = false
        canvasWin.backgroundColor = .clear
        canvasWin.hasShadow = false
        canvasWin.ignoresMouseEvents = true
        canvasWin.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]

        let canvas = AnnotatorCanvasView(frame: NSRect(origin: .zero, size: canvasFrame.size), state: st)
        canvas.autoresizingMask = [.width, .height]
        canvas.onStrokeEnded = { [weak self] in
            self?.recorder.noteAnnotationChanged()
            self?.syncCanvasInteractivity()
        }
        canvasWin.contentView = canvas
        canvasWin.orderFrontRegardless()
        canvasPanel = canvasWin
        canvasView = canvas

        // Draggable HUD pill, left out of the video.
        let hudView = NSHostingView(rootView: AnnotatorHUDView(
            state: st,
            onUndo: { [weak canvas] in canvas?.undo() },
            onClear: { [weak canvas] in canvas?.clear() },
            onStop: { [weak self] in self?.finish() },
            onDiscard: { [weak self] in self?.cancel() }
        ))
        hudView.layoutSubtreeIfNeeded()
        let fitting = hudView.fittingSize
        let hudW = ceil(fitting.width) + 4
        let hudH = max(36, ceil(fitting.height))
        let hudRect = NSRect(
            x: screen.visibleFrame.midX - hudW / 2,
            y: screen.visibleFrame.maxY - hudH - 14,
            width: hudW,
            height: hudH
        )
        let hudWin = LiveOverlayPanel(
            contentRect: hudRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        hudWin.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 11)
        hudWin.isOpaque = false
        hudWin.backgroundColor = .clear
        hudWin.hasShadow = true
        hudWin.ignoresMouseEvents = false
        hudWin.isMovableByWindowBackground = true
        hudWin.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        hudWin.contentView = hudView
        hudWin.orderFrontRegardless()
        hudPanel = hudWin

        onActiveChanged?(true)
        startPointerPolling()
        syncCanvasInteractivity()
        startElapsedTimer()
    }

    func showToast(_ message: String) {
        toastHideWork?.cancel()
        toastPanel?.orderOut(nil)

        let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main
        let view = NSHostingView(rootView: AnnotatorToastView(message: message))
        let fitting = view.fittingSize
        let width = max(260, min(480, fitting.width + 20))
        let height = max(34, fitting.height + 8)

        let frame: NSRect
        if let sf = screen?.visibleFrame {
            frame = NSRect(x: sf.midX - width / 2, y: sf.maxY - height - 24, width: width, height: height)
        } else {
            frame = NSRect(x: 400, y: 700, width: width, height: height)
        }

        let p = NSPanel(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        p.level = .statusBar
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = true
        p.ignoresMouseEvents = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        p.contentView = view
        p.orderFrontRegardless()
        toastPanel = p

        let work = DispatchWorkItem { [weak self] in
            self?.toastPanel?.orderOut(nil)
            self?.toastPanel = nil
        }
        toastHideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: work)
    }

    // MARK: - Interactivity, Modifier Drawing & Elapsed Timer

    private func startElapsedTimer() {
        elapsedTimer?.invalidate()
        let t = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, let started = self.recordingStartedAt else { return }
                self.state?.elapsedSeconds = Int(Date().timeIntervalSince(started))
            }
        }
        RunLoop.main.add(t, forMode: .common)
        elapsedTimer = t
    }

    /// Polls the modifier keys and pointer at 60 Hz. Unlike global event monitors this needs no
    /// Accessibility or Input Monitoring permission.
    private func startPointerPolling() {
        stopPointerPolling()
        let t = Timer(timeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.pollPointer() }
        }
        RunLoop.main.add(t, forMode: .common)
        pointerTimer = t
    }

    private func stopPointerPolling() {
        pointerTimer?.invalidate()
        pointerTimer = nil
        pointerStartPoint = nil
    }

    private func pollPointer() {
        guard let state, !state.drawModeLocked, let canvas = canvasView else { return }
        let kind = NSEvent.modifierFlags.annotationKind
        let point = canvasPoint(fromScreen: NSEvent.mouseLocation)
        if state.pointerDrawingKind != kind {
            canvas.endPointerStroke()
            state.pointerDrawingKind = kind
            pointerStartPoint = kind == nil ? nil : point
        }
        guard let kind, let point else { return }
        if !canvas.isDraggingStroke {
            let start = pointerStartPoint ?? point
            pointerStartPoint = start
            let dx = point.x - start.x
            let dy = point.y - start.y
            guard dx * dx + dy * dy >= 9 else { return }
            canvas.beginPointerStroke(at: start, kind: kind)
        }
        canvas.extendPointerStroke(to: point)
    }

    private func canvasPoint(fromScreen screenPoint: NSPoint) -> CGPoint? {
        guard let panel = canvasPanel, let view = canvasView else { return nil }
        let winPt = panel.convertPoint(fromScreen: screenPoint)
        let point = view.convert(winPt, from: nil)
        return view.bounds.contains(point) ? point : nil
    }

    private func syncCanvasInteractivity() {
        guard let canvasPanel, let state else { return }
        canvasPanel.ignoresMouseEvents = !state.drawModeLocked
        canvasView?.needsDisplay = true
        canvasPanel.invalidateCursorRects(for: canvasView ?? NSView())
    }

    private func teardown(keepCamera: Bool) {
        if !keepCamera { camera.hide() }
        let wasShowing = canvasPanel != nil
        elapsedTimer?.invalidate()
        elapsedTimer = nil
        recordingStartedAt = nil
        stopPointerPolling()
        canvasPanel?.orderOut(nil)
        canvasPanel = nil
        hudPanel?.orderOut(nil)
        hudPanel = nil
        canvasView = nil
        state = nil
        if wasShowing { onActiveChanged?(false) }
    }

    /// The frontmost app and its frontmost window title. Window titles come from the window list,
    /// which macOS only fills in when Screen Recording is granted.
    private static func frontWindow() -> (app: String, bundleID: String, title: String) {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != getpid() else {
            return ("Screen", "", "")
        }
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let title = windows.first {
            ($0[kCGWindowOwnerPID as String] as? pid_t) == app.processIdentifier
                && ($0[kCGWindowLayer as String] as? Int) == 0
        }?[kCGWindowName as String] as? String
        return (app.localizedName ?? "Screen", app.bundleIdentifier ?? "", title ?? "")
    }
}

private extension NSEvent.ModifierFlags {
    var annotationKind: AnnotationStroke.Kind? {
        let relevant = intersection([.shift, .option, .command, .control])
        if relevant == [.shift, .command] { return .rectangle }
        if relevant == .shift { return .freehand }
        return nil
    }
}

// MARK: - Non-activating floating panel (never steals focus from apps underneath)

private final class LiveOverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// MARK: - Observable toolbar state

@MainActor
private final class AnnotatorState: ObservableObject {
    @Published var drawModeLocked: Bool = false { didSet { onInteractivityChanged?() } }
    @Published var pointerDrawingKind: AnnotationStroke.Kind? { didSet { onInteractivityChanged?() } }
    @Published var strokeCount: Int = 0
    @Published var elapsedSeconds: Int = 0
    @Published var micAuthorized: Bool = false

    var onInteractivityChanged: (() -> Void)?

    var isDrawingActive: Bool { drawModeLocked || pointerDrawingKind != nil }

    var elapsedLabel: String {
        String(format: "%d:%02d", elapsedSeconds / 60, elapsedSeconds % 60)
    }
}

// MARK: - Transparent High-FPS CoreGraphics Drawing Canvas (no border so .mp4 stays pristine)

@MainActor
private final class AnnotatorCanvasView: NSView {
    private let state: AnnotatorState
    private var strokes: [AnnotationStroke] = []
    private var activeStroke: AnnotationStroke?

    var isDraggingStroke: Bool { activeStroke != nil }
    var onStrokeEnded: (() -> Void)?

    init(frame: NSRect, state: AnnotatorState) {
        self.state = state
        super.init(frame: frame)
        wantsLayer = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func resetCursorRects() {
        if state.isDrawingActive {
            addCursorRect(bounds, cursor: .crosshair)
        }
    }

    func undo() {
        guard !strokes.isEmpty else { return }
        strokes.removeLast()
        state.strokeCount = strokes.count
        needsDisplay = true
    }

    func clear() {
        strokes.removeAll()
        activeStroke = nil
        state.strokeCount = 0
        needsDisplay = true
    }

    func beginPointerStroke(at pt: CGPoint, kind: AnnotationStroke.Kind) {
        activeStroke = AnnotationStroke(points: [pt], kind: kind)
        needsDisplay = true
    }

    func extendPointerStroke(to pt: CGPoint) {
        guard var s = activeStroke, let start = s.points.first, let last = s.points.last else { return }
        if s.kind == .rectangle {
            guard pt != last else { return }
            s.points = [start, pt]
        } else {
            let dx = pt.x - last.x
            let dy = pt.y - last.y
            guard dx * dx + dy * dy >= 4 else { return }
            s.points.append(pt)
        }
        activeStroke = s
        needsDisplay = true
    }

    func endPointerStroke() {
        if let s = activeStroke {
            if s.isComplete {
                strokes.append(s)
                state.strokeCount = strokes.count
            }
            activeStroke = nil
            needsDisplay = true
            onStrokeEnded?()
        }
    }

    override func mouseDown(with event: NSEvent) {
        beginPointerStroke(at: convert(event.locationInWindow, from: nil), kind: event.modifierFlags.annotationKind ?? .freehand)
    }

    override func mouseDragged(with event: NSEvent) {
        extendPointerStroke(to: convert(event.locationInWindow, from: nil))
    }

    override func mouseUp(with event: NSEvent) {
        if activeStroke?.kind == .rectangle { extendPointerStroke(to: convert(event.locationInWindow, from: nil)) }
        endPointerStroke()
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.clear(bounds)
        let all = activeStroke.map { strokes + [$0] } ?? strokes
        FrameImages.drawStrokes(all, in: ctx)
    }
}

// MARK: - Floating Draggable Recording HUD & Toast (excluded from .mp4)

private struct AnnotatorHUDView: View {
    @ObservedObject var state: AnnotatorState
    let onUndo: () -> Void
    let onClear: () -> Void
    let onStop: () -> Void
    let onDiscard: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            // Live recording dot + timer + mic indicator
            HStack(spacing: 5) {
                Circle()
                    .fill(Color.red)
                    .frame(width: 8, height: 8)
                Text(state.elapsedLabel)
                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.primary)
                Image(systemName: state.micAuthorized ? "mic.fill" : "mic.slash")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(state.micAuthorized ? Color.red.opacity(0.85) : .secondary)
            }

            Divider().frame(height: 14)

            // Modifier drawing shortcuts and active state
            HStack(spacing: 4) {
                Image(systemName: "scribble.variable")
                    .font(.system(size: 10.5, weight: .semibold))
                Text("⇧ Draw · ⇧⌘ Rectangle")
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
            }
            .foregroundStyle(state.isDrawingActive ? Color(red: 0.98, green: 0.27, blue: 0.22) : .secondary)

            // Undo & clear strokes
            HStack(spacing: 7) {
                Button(action: onUndo) {
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 11, weight: .medium))
                }
                .buttonStyle(.plain)
                .disabled(state.strokeCount == 0)
                .opacity(state.strokeCount == 0 ? 0.3 : 0.85)
                .help("Undo stroke")

                Button(action: onClear) {
                    Image(systemName: "trash")
                        .font(.system(size: 11, weight: .medium))
                }
                .buttonStyle(.plain)
                .disabled(state.strokeCount == 0)
                .opacity(state.strokeCount == 0 ? 0.3 : 0.85)
                .help("Clear drawings")
            }

            Divider().frame(height: 14)

            Button(action: onStop) {
                HStack(spacing: 4) {
                    Image(systemName: "stop.fill")
                        .font(.system(size: 8.5, weight: .bold))
                    Text("Stop · esc")
                        .font(.system(size: 11, weight: .semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(Capsule(style: .continuous).fill(Color.red))
            }
            .buttonStyle(.plain)

            Button(action: onDiscard) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .padding(3)
            }
            .buttonStyle(.plain)
            .help("Discard recording")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .fixedSize(horizontal: true, vertical: true)
        .background(
            Capsule(style: .continuous)
                .fill(.ultraThickMaterial)
                .shadow(color: .black.opacity(0.24), radius: 12, y: 5)
        )
        .overlay(
            Capsule(style: .continuous)
                .stroke(Color.primary.opacity(0.14), lineWidth: 0.75)
        )
    }
}

private struct AnnotatorToastView: View {
    let message: String

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "video.fill")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(Color.accentColor)
            Text(message)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.primary)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(
            Capsule(style: .continuous)
                .fill(.ultraThickMaterial)
        )
        .overlay(
            Capsule(style: .continuous)
                .stroke(Color.primary.opacity(0.14), lineWidth: 0.75)
        )
    }
}
