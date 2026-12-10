import AppKit
import Carbon.HIToolbox
import ChalkCore
import ServiceManagement

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let session = RecordingSession()
    private let hotkeys = Hotkeys()
    private let settings = SettingsWindowController()
    private let hostedShare = HostedShareWindow()
    private var item: NSStatusItem!

    private let recordItem = NSMenuItem(title: "Start Recording", action: #selector(toggleRecording), keyEquivalent: "a")
    private let drawItem = NSMenuItem(title: "Draw Mode", action: #selector(toggleDraw), keyEquivalent: "d")
    private let discardItem = NSMenuItem(title: "Discard Recording", action: #selector(discard), keyEquivalent: "")
    private let transcriptItem = NSMenuItem(title: "Copy Last Transcript", action: #selector(copyTranscript), keyEquivalent: "")
    private let shareItem = NSMenuItem(title: "Copy Share Link…", action: #selector(shareLastRecording), keyEquivalent: "")
    private let loginItem = NSMenuItem(title: "Open at Login", action: #selector(toggleLogin), keyEquivalent: "")

    private enum HotkeyID: UInt32 { case record = 1, stop, draw, escape }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Paths.ensure()

        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = ArrowclipIdentity.menuBarIcon()
        item.button?.toolTip = "Arrowclip"

        let menu = NSMenu()
        menu.delegate = self
        recordItem.keyEquivalentModifierMask = [.option, .shift]
        drawItem.keyEquivalentModifierMask = [.option, .shift]
        for it in [recordItem, drawItem, discardItem] {
            it.target = self
            menu.addItem(it)
        }
        menu.addItem(.separator())
        transcriptItem.target = self
        menu.addItem(transcriptItem)
        shareItem.target = self
        menu.addItem(shareItem)
        menu.addItem(withTitle: "Open Recordings Folder", action: #selector(openRecordings), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Settings…", action: #selector(openSettings), keyEquivalent: ",").target = self
        loginItem.target = self
        menu.addItem(loginItem)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Arrowclip", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.menu = menu

        session.onActiveChanged = { [weak self] active in self?.recordingChanged(active) }
        session.onPermissionRequired = { [weak self] in
            self?.session.showToast("Grant Screen Recording to Arrowclip in System Settings, then try again")
            self?.settings.show()
        }

        hotkeys.register(id: HotkeyID.record.rawValue, keyCode: kVK_ANSI_A, modifiers: optionKey | shiftKey) { [weak self] in
            self?.session.toggle()
        }
        hotkeys.register(id: HotkeyID.stop.rawValue, keyCode: kVK_ANSI_A, modifiers: controlKey | shiftKey) { [weak self] in
            self?.session.finish()
        }
        hotkeys.register(id: HotkeyID.draw.rawValue, keyCode: kVK_ANSI_D, modifiers: optionKey | shiftKey) { [weak self] in
            self?.session.toggleDrawMode()
        }
    }

    func menuWillOpen(_ menu: NSMenu) {
        let active = session.isActive
        recordItem.title = active ? "Stop Recording" : "Start Recording"
        drawItem.isEnabled = active
        drawItem.state = session.isDrawModeLocked ? .on : .off
        discardItem.isHidden = !active
        transcriptItem.isEnabled = lastTranscript() != nil
        shareItem.isEnabled = !active && latestRecording() != nil
        loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    /// Esc stops a recording. It is registered only while recording so Esc works normally otherwise.
    private func recordingChanged(_ active: Bool) {
        item.button?.contentTintColor = active ? .systemRed : nil
        if active {
            hostedShare.close()
            hotkeys.register(id: HotkeyID.escape.rawValue, keyCode: kVK_Escape, modifiers: 0) { [weak self] in
                self?.session.finish()
            }
        } else {
            hotkeys.unregister(id: HotkeyID.escape.rawValue)
        }
    }

    private func lastTranscript() -> String? {
        guard let folder = session.store.recordings().first,
              let text = session.store.info(at: folder)?.transcript,
              !text.isEmpty else { return nil }
        return text
    }

    private func latestRecording() -> (file: URL, createdAt: Date)? {
        guard let folder = session.store.recordings().first,
              let recording = session.store.info(at: folder) else { return nil }
        let file = folder.appendingPathComponent(RecordingStore.videoName)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return (file, recording.createdAt)
    }

    @objc private func toggleRecording() { session.toggle() }
    @objc private func toggleDraw() { session.toggleDrawMode() }
    @objc private func discard() { session.cancel() }

    @objc private func copyTranscript() {
        guard let text = lastTranscript() else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    @objc private func shareLastRecording() {
        guard !session.isActive, let recording = latestRecording() else { return }
        hostedShare.show(video: recording.file, createdAt: recording.createdAt)
    }

    @objc private func openRecordings() {
        let root = session.store.root
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        NSWorkspace.shared.open(root)
    }

    @objc private func openSettings() { settings.show() }

    @objc private func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
        } catch {
            Log.write("login item: \(error)")
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
}
