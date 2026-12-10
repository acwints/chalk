import AVFoundation
import AppKit
import SwiftUI

@MainActor
final class SettingsWindowController {
    private var window: NSWindow?

    func show() {
        if window == nil {
            let w = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 440, height: 420),
                styleMask: [.titled, .closable],
                backing: .buffered,
                defer: false
            )
            w.title = "Arrowclip Settings"
            w.isReleasedWhenClosed = false
            w.contentView = NSHostingView(rootView: SettingsView())
            w.center()
            window = w
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }
}

private struct SettingsView: View {
    @State private var config = Config.load()

    var body: some View {
        Form {
            Section("Camera") {
                Toggle("Show camera in recordings", isOn: $config.camera)
                HStack {
                    Text("Preset")
                    Spacer()
                    if config.usesWonPreset {
                        Text("WON.ai").foregroundStyle(.secondary)
                    } else {
                        Button("Use WON.ai") { config.applyWonPreset() }
                    }
                }
                .disabled(!config.camera)
                Toggle("Studio light", isOn: $config.studioLight)
                    .disabled(!config.camera)
                Toggle("Black background", isOn: $config.blackBackground)
                    .disabled(!config.camera)
                HStack {
                    Text("Logo")
                    Spacer()
                    Text(config.logoPath.map { $0 == Config.wonLogo ? "WON.ai" : ($0 as NSString).lastPathComponent } ?? "None")
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Button("Choose…", action: chooseLogo)
                    if config.logoPath != nil {
                        Button("Remove") { config.logoPath = nil }
                    }
                }
                .disabled(!config.camera)
            }
            Section("Captions") {
                Toggle("Show live captions while recording", isOn: $config.liveCaptions)
            }
            Section("Permissions") {
                PermissionRow(title: "Screen Recording", granted: CGPreflightScreenCaptureAccess(), pane: "Privacy_ScreenCapture")
                PermissionRow(title: "Microphone", granted: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized, pane: "Privacy_Microphone")
                PermissionRow(title: "Camera", granted: AVCaptureDevice.authorizationStatus(for: .video) == .authorized, pane: "Privacy_Camera")
            }
        }
        .formStyle(.grouped)
        .frame(width: 440)
        .onChange(of: config) { _, new in new.save() }
    }

    private func chooseLogo() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.png, .pdf, .svg, .jpeg]
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url {
            config.logoPath = url.path
        }
    }
}

private struct PermissionRow: View {
    let title: String
    let granted: Bool
    let pane: String

    var body: some View {
        HStack {
            Text(title)
            Spacer()
            if granted {
                Text("Granted").foregroundStyle(.secondary)
            } else {
                Button("Open System Settings") {
                    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") {
                        NSWorkspace.shared.open(url)
                    }
                }
            }
        }
    }
}
