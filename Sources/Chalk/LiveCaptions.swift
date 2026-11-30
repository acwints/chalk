import AppKit
import Combine
import ChalkCore
import SwiftUI

@MainActor
final class LiveCaptions {
    private final class State: ObservableObject { @Published var text = "" }
    private struct CaptionView: View {
        @ObservedObject var state: State
        var body: some View {
            Text(state.text)
                .font(.system(size: 24, weight: .semibold))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .minimumScaleFactor(0.75)
                .truncationMode(.head)
                .padding(.horizontal, 20).padding(.vertical, 12)
                .background(.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 12))
                .padding(4)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
    }
    private let state = State()
    private var panel: NSPanel?
    private var hide: DispatchWorkItem?

    func prepare(displayID: CGDirectDisplayID?) {
        close()
        guard let screen = NSScreen.screens.first(where: {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
        }) ?? NSScreen.main else { return }
        let width = min(720, screen.visibleFrame.width - 40)
        let window = NSPanel(
            contentRect: NSRect(x: screen.visibleFrame.midX - width / 2, y: screen.visibleFrame.minY + 70, width: width, height: 110),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false
        )
        window.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 12)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.ignoresMouseEvents = true
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        window.contentView = NSHostingView(rootView: CaptionView(state: state))
        panel = window
    }

    func update(_ text: String) {
        let phrase = CaptionText.visiblePhrase(text)
        guard !phrase.isEmpty, let panel else { return }
        hide?.cancel()
        state.text = phrase
        panel.orderFrontRegardless()
        let item = DispatchWorkItem { [weak self] in self?.panel?.orderOut(nil) }
        hide = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5, execute: item)
    }

    func close() {
        hide?.cancel()
        hide = nil
        panel?.orderOut(nil)
        panel = nil
        state.text = ""
    }
}
