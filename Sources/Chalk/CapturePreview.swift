import AppKit
import Carbon.HIToolbox
import ChalkCore

/// A local framing guide and live countdown that comes down before ScreenCaptureKit starts.
@MainActor
final class CapturePreview: NSObject {
    private let panel: CapturePreviewPanel
    private let guide: CaptureGuideView
    private let displayArea: CGRect
    private let onStartNow: () -> Void
    private let onCancel: () -> Void
    private let onAdjusted: () -> Void
    private let onDragChanged: (Bool) -> Void
    private let formats = NSSegmentedControl(labels: ["Desktop", "Portrait (9:16)"], trackingMode: .selectOne, target: nil, action: nil)
    private let startNow = NSButton(title: "Start Now", target: nil, action: nil)
    private let controls = NSStackView()
    private let toolbar = NSVisualEffectView()
    private let countdown = NSTextField(labelWithString: "")
    private let countdownBadge = NSVisualEffectView()
    private var format: CaptureFormat
    private var center: CGPoint
    private var captureFrame: CGRect
    private var isClosed = false

    var currentFormat: CaptureFormat { format }
    var currentCaptureFrame: CGRect { captureFrame }

    var windowIDs: Set<CGWindowID> {
        panel.windowNumber > 0 ? [CGWindowID(panel.windowNumber)] : []
    }

    init(
        screen: NSScreen,
        format: CaptureFormat,
        onStartNow: @escaping () -> Void,
        onCancel: @escaping () -> Void,
        onAdjusted: @escaping () -> Void,
        onDragChanged: @escaping (Bool) -> Void
    ) {
        let visible = screen.frame.intersection(screen.visibleFrame)
        let area = visible.isEmpty ? screen.frame : visible
        displayArea = area
        self.format = format
        self.onStartNow = onStartNow
        self.onCancel = onCancel
        self.onAdjusted = onAdjusted
        self.onDragChanged = onDragChanged
        center = CGPoint(x: area.midX, y: area.midY)
        captureFrame = VideoGeometry.captureFrame(format: format, in: area)
        guide = CaptureGuideView(frame: CGRect(origin: .zero, size: area.size))
        panel = CapturePreviewPanel(
            contentRect: area,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        super.init()

        panel.setFrame(area, display: false)
        panel.title = "Recording Preview"
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 11)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.contentView = guide
        panel.onCancel = { [weak self] in self?.cancelPressed() }

        guide.onMove = { [weak self] point in self?.move(to: point) }
        guide.onDragChanged = { [weak self] dragging in
            guard let self, !self.isClosed else { return }
            self.onDragChanged(dragging)
        }
        guide.onNudge = { [weak self] in
            guard let self, !self.isClosed else { return }
            self.onAdjusted()
        }
        configureControls()
        updateFrame()
    }

    func show() {
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(guide)
    }

    func setFormat(_ newFormat: CaptureFormat) {
        guard !isClosed, format != newFormat else { return }
        format = newFormat
        formats.selectedSegment = format == .portrait ? 1 : 0
        updateFrame()
        panel.makeFirstResponder(guide)
        onAdjusted()
    }

    func showCountdown(_ seconds: Int) {
        guard !isClosed else { return }
        countdown.stringValue = String(seconds)
        countdown.setAccessibilityLabel("Recording starts in \(seconds) seconds")
        positionCountdownBadge()
        countdownBadge.isHidden = false
    }

    func hideCountdown() {
        guard !isClosed else { return }
        countdownBadge.isHidden = true
    }

    func close() {
        guard !isClosed else { return }
        isClosed = true
        panel.orderOut(nil)
    }

    @objc private func startNowPressed() {
        guard !isClosed else { return }
        onStartNow()
    }

    @objc private func cancelPressed() {
        guard !isClosed else { return }
        onCancel()
    }

    @objc private func formatChanged() {
        guard !isClosed else { return }
        let selected: CaptureFormat = formats.selectedSegment == 1 ? .portrait : .wide
        guard selected != format else {
            panel.makeFirstResponder(guide)
            return
        }
        format = selected
        updateFrame()
        panel.makeFirstResponder(guide)
        onAdjusted()
    }

    private func move(to localPoint: CGPoint) {
        guard !isClosed, format == .portrait else { return }
        center = CGPoint(x: localPoint.x + displayArea.minX, y: localPoint.y + displayArea.minY)
        updateFrame()
    }

    private func updateFrame() {
        captureFrame = VideoGeometry.captureFrame(format: format, in: displayArea, center: center)
        if format == .portrait { center = CGPoint(x: captureFrame.midX, y: captureFrame.midY) }
        let local = captureFrame.offsetBy(dx: -displayArea.minX, dy: -displayArea.minY)
        guide.captureFrame = local
        let isMovable = format == .portrait
        if guide.isMovable != isMovable { guide.isMovable = isMovable }
        if !countdownBadge.isHidden { positionCountdownBadge() }
    }

    private func positionCountdownBadge() {
        let badgeWidth: CGFloat = 78
        let textHeight = ceil(countdown.fittingSize.height)
        let badgeHeight = textHeight + 16
        countdown.frame = CGRect(x: 0, y: 8, width: badgeWidth, height: textHeight)
        countdownBadge.frame = CGRect(
            x: guide.captureFrame.midX - badgeWidth / 2,
            y: guide.captureFrame.midY - badgeHeight / 2,
            width: badgeWidth, height: badgeHeight
        )
    }

    private func configureControls() {
        formats.setAccessibilityLabel("Recording Format")
        formats.selectedSegment = format == .portrait ? 1 : 0
        formats.target = self
        formats.action = #selector(formatChanged)
        startNow.target = self
        startNow.action = #selector(startNowPressed)
        startNow.bezelStyle = .rounded
        startNow.keyEquivalent = "\r"
        panel.defaultButtonCell = startNow.cell as? NSButtonCell
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancelPressed))
        cancel.bezelStyle = .rounded
        cancel.keyEquivalent = "\u{1b}"

        controls.orientation = .horizontal
        controls.alignment = .centerY
        controls.spacing = 10
        controls.detachesHiddenViews = true
        for control in [formats as NSView, cancel, startNow] { controls.addArrangedSubview(control) }
        applyMaterial(to: toolbar)
        toolbar.addSubview(controls)
        guide.addSubview(toolbar)
        positionToolbar()

        countdown.font = .monospacedDigitSystemFont(ofSize: 48, weight: .semibold)
        countdown.alignment = .center
        applyMaterial(to: countdownBadge)
        countdownBadge.addSubview(countdown)
        guide.addSubview(countdownBadge)
        countdownBadge.isHidden = true
    }

    private func positionToolbar() {
        let size = controls.fittingSize
        let padding = CGPoint(x: 12, y: 9)
        let width = size.width + padding.x * 2
        let height = size.height + padding.y * 2
        controls.frame = CGRect(origin: padding, size: size)
        toolbar.frame = CGRect(x: guide.bounds.midX - width / 2, y: guide.bounds.maxY - height - 16,
                               width: width, height: height)
    }

    private func applyMaterial(to background: NSVisualEffectView) {
        background.material = .hudWindow
        background.blendingMode = .behindWindow
        background.state = .active
        background.wantsLayer = true
        background.layer?.cornerRadius = 12
        background.layer?.masksToBounds = true
    }
}

private final class CapturePreviewPanel: NSPanel {
    var onCancel: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) { onCancel?() }
}

private final class CaptureGuideView: NSView {
    var captureFrame: CGRect = .zero {
        didSet { if captureFrame != oldValue { updateGuide() } }
    }
    var isMovable = false {
        didSet {
            toolTip = isMovable ? "Drag the portrait frame or move it with the arrow keys." : nil
            updateGuide()
        }
    }
    var onMove: ((CGPoint) -> Void)?
    var onDragChanged: ((Bool) -> Void)?
    var onNudge: (() -> Void)?
    private var dragOffset = CGPoint.zero
    private var isDragging = false

    override var acceptsFirstResponder: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.clear(bounds)
        // Slightly fill the opening so transparent-window hit testing can start a drag inside it.
        ctx.setFillColor(NSColor.black.withAlphaComponent(0.015).cgColor)
        ctx.fill(bounds)
        ctx.addRect(bounds)
        ctx.addRect(captureFrame)
        ctx.setFillColor(NSColor.black.withAlphaComponent(0.45).cgColor)
        ctx.drawPath(using: .eoFill)
        ctx.setLineWidth(2)
        ctx.setStrokeColor(NSColor.controlAccentColor.cgColor)
        ctx.stroke(captureFrame.insetBy(dx: 1, dy: 1))
    }

    override func resetCursorRects() {
        super.resetCursorRects()
        if isMovable { addCursorRect(captureFrame, cursor: .openHand) }
    }

    override func mouseDown(with event: NSEvent) {
        guard isMovable else { return }
        let point = convert(event.locationInWindow, from: nil)
        dragOffset = captureFrame.contains(point)
            ? CGPoint(x: captureFrame.midX - point.x, y: captureFrame.midY - point.y)
            : .zero
        window?.makeFirstResponder(self)
        isDragging = true
        onDragChanged?(true)
        mouseDragged(with: event)
    }

    override func mouseDragged(with event: NSEvent) {
        guard isMovable else { return }
        let point = convert(event.locationInWindow, from: nil)
        onMove?(CGPoint(x: point.x + dragOffset.x, y: point.y + dragOffset.y))
    }

    override func mouseUp(with event: NSEvent) {
        guard isDragging else { return }
        isDragging = false
        onDragChanged?(false)
    }

    override func keyDown(with event: NSEvent) {
        switch Int(event.keyCode) {
        case kVK_LeftArrow: nudge(x: -12, y: 0)
        case kVK_RightArrow: nudge(x: 12, y: 0)
        case kVK_UpArrow: nudge(x: 0, y: 12)
        case kVK_DownArrow: nudge(x: 0, y: -12)
        default: super.keyDown(with: event)
        }
    }

    private func nudge(x: CGFloat, y: CGFloat) {
        guard isMovable else { return }
        onMove?(CGPoint(x: captureFrame.midX + x, y: captureFrame.midY + y))
        onNudge?()
    }

    private func updateGuide() {
        needsDisplay = true
        window?.invalidateCursorRects(for: self)
    }
}
