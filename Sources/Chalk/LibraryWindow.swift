import AppKit
import AVKit
import ChalkCore
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class LibraryWindow: NSObject, NSWindowDelegate {
    typealias Share = (URL, Date, String?, URL?) throws -> Void

    private let store: RecordingStore
    private let share: Share
    private var window: NSWindow?
    private var model: LibraryModel?

    init(store: RecordingStore, share: @escaping Share) {
        self.store = store
        self.share = share
    }

    func show() {
        if window == nil {
            let model = LibraryModel(store: store, share: share)
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 1040, height: 670),
                styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
            )
            window.title = "Arrowclip Library"
            window.contentMinSize = NSSize(width: 720, height: 470)
            window.isReleasedWhenClosed = false
            window.delegate = self
            window.contentView = NSHostingView(rootView: LibraryView(model: model))
            window.center()
            window.setFrameAutosaveName("Arrowclip Library")
            model.window = window
            self.model = model
            self.window = window
        }
        model?.refresh()
        NSApp.setActivationPolicy(.regular)
        NSApp.activate()
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
        window?.makeKeyAndOrderFront(nil)
    }

    func recordingSaved(_ folder: URL) { model?.refresh(selecting: folder) }

    func pausePlayback() { model?.player.pause() }

    func windowWillClose(_ notification: Notification) {
        model?.player.pause()
        model?.window = nil
        model = nil
        window = nil
        NSApp.setActivationPolicy(.accessory)
    }
}

private struct LibraryClip: Identifiable {
    let id: URL
    let info: RecordingInfo
    var details: RecordingLibraryDetails

    var video: URL { id.appendingPathComponent(RecordingStore.videoName) }
    var thumbnail: URL { id.appendingPathComponent(RecordingStore.contactSheetName) }
    var title: String {
        if let title = details.title, !title.isEmpty { return title }
        let window = info.sourceWindowTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !window.isEmpty { return window }
        return info.sourceApp.isEmpty || info.sourceApp == "Screen" ? "Screen Recording" : info.sourceApp
    }
}

@MainActor
private final class LibraryModel: ObservableObject {
    @Published private(set) var clips: [LibraryClip] = []
    @Published var selection: URL? { didSet { if oldValue != selection { loadSelection() } } }
    @Published private(set) var duration: Double?
    @Published private(set) var isTrimming = false
    @Published private(set) var work: String?
    @Published private(set) var copied = false
    @Published var error: String?

    let player = AVPlayer()
    let playerView = AVPlayerView()
    weak var window: NSWindow?

    private let store: RecordingStore
    private let share: LibraryWindow.Share
    private var load: Task<Void, Never>?
    private var copiedReset: Task<Void, Never>?
    private var copiedTempDirectory: URL?

    init(store: RecordingStore, share: @escaping LibraryWindow.Share) {
        self.store = store
        self.share = share
        playerView.player = player
        playerView.controlsStyle = .floating
        playerView.videoGravity = .resizeAspect
        playerView.showsFrameSteppingButtons = true
        playerView.showsSharingServiceButton = false
        playerView.allowsVideoFrameAnalysis = false
    }

    var selected: LibraryClip? { clips.first { $0.id == selection } }
    var hasTrim: Bool { selected.map { trim(for: $0.details) != nil } ?? false }
    var isBusy: Bool { work != nil || isTrimming }

    func refresh(selecting folder: URL? = nil) {
        clips = store.recordings().compactMap { folder in
            guard let info = store.info(at: folder),
                  FileManager.default.fileExists(atPath: folder.appendingPathComponent(RecordingStore.videoName).path) else { return nil }
            return LibraryClip(id: folder, info: info, details: store.libraryDetails(at: folder))
        }
        if let folder, !isBusy, let clip = clips.first(where: { $0.id.path == folder.path }) {
            selection = clip.id
        } else if selected == nil {
            selection = clips.first?.id
        }
    }

    private func loadSelection() {
        load?.cancel()
        copiedReset?.cancel()
        copied = false
        player.pause()
        player.replaceCurrentItem(with: nil)
        duration = nil
        isTrimming = false
        guard let clip = selected else { return }
        let asset = AVURLAsset(url: clip.video, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        load = Task { [weak self] in
            do {
                let (length, playable) = try await asset.load(.duration, .isPlayable)
                try Task.checkCancellation()
                guard let self else { return }
                guard playable, length.seconds.isFinite, length.seconds > 0 else {
                    self.error = "This recording can’t be played."
                    return
                }
                self.duration = length.seconds
                let item = AVPlayerItem(asset: asset)
                self.player.replaceCurrentItem(with: item)
                self.applyTrim(to: item)
            } catch {
                guard !Task.isCancelled else { return }
                self?.error = "Couldn’t open the recording."
            }
        }
    }

    func rename(_ value: String) {
        guard var clip = selected else { return }
        let title = value.trimmingCharacters(in: .whitespacesAndNewlines)
        clip.details.title = title.isEmpty ? nil : title
        save(clip)
    }

    func toggleKeep() {
        guard var clip = selected else { return }
        clip.details.isKept.toggle()
        save(clip)
    }

    func beginTrim() {
        guard let item = player.currentItem, let duration, !isBusy else { return }
        guard playerView.canBeginTrimming else {
            error = "Trimming isn’t available for this recording."
            return
        }
        player.pause()
        isTrimming = true
        playerView.beginTrimming { [weak self, weak item] result in
            Task { @MainActor in
                guard let self, let item, self.player.currentItem === item, var clip = self.selected else { return }
                self.isTrimming = false
                if result == .okButton {
                    let start = self.clamp(item.reversePlaybackEndTime.seconds, to: duration, fallback: 0)
                    let end = self.clamp(item.forwardPlaybackEndTime.seconds, to: duration, fallback: duration)
                    if end > start {
                        let isFullLength = start == 0 && end >= duration
                        clip.details.trimStart = isFullLength ? nil : start
                        clip.details.trimEnd = isFullLength ? nil : end
                        self.save(clip)
                    } else {
                        self.error = "Move the trim handles farther apart."
                    }
                }
                self.applyTrim(to: item)
            }
        }
    }

    func resetTrim() {
        guard var clip = selected else { return }
        clip.details.trimStart = nil
        clip.details.trimEnd = nil
        save(clip)
        if let item = player.currentItem { applyTrim(to: item) }
    }

    private func trim(for details: RecordingLibraryDetails) -> ClosedRange<Double>? {
        guard let duration, let start = details.trimStart, let end = details.trimEnd,
              start.isFinite, end.isFinite, start >= 0, start < min(end, duration) else { return nil }
        return start...min(end, duration)
    }

    private func applyTrim(to item: AVPlayerItem) {
        let range = selected.flatMap { trim(for: $0.details) }
        item.reversePlaybackEndTime = range.map { CMTime(seconds: $0.lowerBound, preferredTimescale: 60_000) } ?? .invalid
        item.forwardPlaybackEndTime = range.map { CMTime(seconds: $0.upperBound, preferredTimescale: 60_000) } ?? .invalid
        player.seek(to: item.reversePlaybackEndTime.isValid ? item.reversePlaybackEndTime : .zero,
                    toleranceBefore: .zero, toleranceAfter: .zero)
    }

    private func clamp(_ seconds: Double, to duration: Double, fallback: Double) -> Double {
        seconds.isFinite ? min(duration, max(0, seconds)) : fallback
    }

    private func save(_ clip: LibraryClip) {
        guard let index = clips.firstIndex(where: { $0.id == clip.id }) else { return }
        do {
            try store.saveLibraryDetails(clip.details, at: clip.id)
            clips[index] = clip
        } catch {
            self.error = "Couldn’t save changes to this recording."
        }
    }

    func export() {
        guard let clip = selected, let window, duration != nil, !isBusy else { return }
        let range = trim(for: clip.details)
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.mpeg4Movie]
        let title = clip.title.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        panel.nameFieldStringValue = String(title.prefix(70)) + (range == nil ? ".mp4" : " (Trimmed).mp4")
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let destination = panel.url, let self else { return }
            self.work = "Exporting MP4…"
            Task {
                defer { self.work = nil }
                do {
                    try await ClipExport.export(source: clip.video, to: destination, trim: range)
                } catch {
                    self.error = error.localizedDescription
                }
            }
        }
    }

    func copySelection() {
        guard let clip = selected, duration != nil, !isBusy else { return }
        guard let range = trim(for: clip.details) else {
            placeOnClipboard(clip.video)
            return
        }

        work = "Preparing Trimmed Clip…"
        Task {
            defer { work = nil }
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent("arrowclip-copy-\(UUID().uuidString)", isDirectory: true)
            let output = directory.appendingPathComponent(RecordingStore.videoName)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                try await ClipExport.export(source: clip.video, to: output, trim: range)
                if let previous = copiedTempDirectory { try? FileManager.default.removeItem(at: previous) }
                copiedTempDirectory = directory
                placeOnClipboard(output)
            } catch {
                try? FileManager.default.removeItem(at: directory)
                self.error = error.localizedDescription
            }
        }
    }

    private func placeOnClipboard(_ url: URL) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.writeObjects([url as NSURL])
        copied = true
        copiedReset?.cancel()
        copiedReset = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.8))
            guard !Task.isCancelled else { return }
            self?.copied = false
        }
    }

    func shareSelection() {
        guard let clip = selected, duration != nil, !isBusy else { return }
        player.pause()
        guard let range = trim(for: clip.details) else {
            do {
                try share(clip.video, clip.info.createdAt, clip.details.title, nil)
            } catch {
                self.error = error.localizedDescription
            }
            return
        }

        work = "Preparing Trimmed Clip…"
        Task {
            defer { work = nil }
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let output = directory.appendingPathComponent(RecordingStore.videoName)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                var handedOff = false
                defer { if !handedOff { try? FileManager.default.removeItem(at: directory) } }
                try await ClipExport.export(source: clip.video, to: output, trim: range)
                guard window != nil else { return }
                try share(output, clip.info.createdAt, clip.details.title, directory)
                handedOff = true
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct LibraryView: View {
    @ObservedObject var model: LibraryModel
    @State private var query = ""
    @State private var isRenaming = false
    @State private var name = ""

    private var visibleClips: [LibraryClip] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty ? model.clips : model.clips.filter { $0.title.localizedStandardContains(query) }
    }

    var body: some View {
        HSplitView {
            sidebar.frame(minWidth: 220, idealWidth: 272, maxWidth: 360)
            if let clip = model.selected {
                editor(clip).frame(minWidth: 470, maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView("No Recordings", systemImage: "film")
                    .frame(minWidth: 470, maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .alert("Rename Recording", isPresented: $isRenaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") { model.rename(name) }
        }
        .alert("Recording", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            Button("OK", role: .cancel) { model.error = nil }
        } message: {
            Text(model.error ?? "")
        }
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField("Search Recordings", text: $query)
                .textFieldStyle(.roundedBorder)
                .disabled(model.isTrimming)
                .padding(.horizontal, 12)
                .padding(.top, 12)
            List(selection: $model.selection) {
                ForEach(visibleClips) { clip in
                    HStack(spacing: 10) {
                        thumbnail(clip)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(clip.title).fontWeight(.medium).lineLimit(1)
                            Text(clip.info.createdAt.formatted(date: .abbreviated, time: .shortened))
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        if clip.details.isKept {
                            Image(systemName: "pin.fill").font(.caption)
                                .accessibilityLabel("Kept")
                        }
                    }
                    .frame(minHeight: 42)
                    .tag(clip.id)
                }
            }
            .listStyle(.sidebar)
            .disabled(model.isBusy)
            .overlay {
                if visibleClips.isEmpty, !model.clips.isEmpty {
                    ContentUnavailableView.search(text: query)
                }
            }
        }
    }

    private func thumbnail(_ clip: LibraryClip) -> some View {
        Group {
            if let image = NSImage(contentsOf: clip.thumbnail) {
                Image(nsImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: "film").font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(width: 48, height: 34)
        .background(.quaternary)
        .clipShape(.rect(cornerRadius: 5))
        .accessibilityHidden(true)
    }

    private func editor(_ clip: LibraryClip) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text(clip.title).font(.title3.weight(.semibold)).lineLimit(1).help(clip.title)
                Spacer(minLength: 8)
                Button(clip.details.isKept ? "Unkeep" : "Keep", systemImage: clip.details.isKept ? "pin.slash" : "pin") {
                    model.toggleKeep()
                }
                .help(clip.details.isKept ? "Unkeep This Recording" : "Keep This Recording")
                Button("Rename…", systemImage: "pencil") {
                    name = clip.title
                    isRenaming = true
                }
            }
            .disabled(model.isBusy)

            PlayerSurface(view: model.playerView)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(.black)
                .clipShape(.rect(cornerRadius: 9))

            HStack(spacing: 8) {
                Button("Trim…", systemImage: "scissors", action: model.beginTrim)
                if model.hasTrim { Button("Reset Trim", action: model.resetTrim) }
                Spacer(minLength: 6)
                if let work = model.work {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    Text(work).foregroundStyle(.secondary).lineLimit(1)
                }
                Button(model.copied ? "Copied" : "Copy File", systemImage: model.copied ? "checkmark" : "doc.on.doc", action: model.copySelection)
                    .help("Copy local MP4 file to clipboard")
                Button("Export MP4…", action: model.export)
                Button("Share Link…", systemImage: "link", action: model.shareSelection)
                    .buttonStyle(.borderedProminent)
                    .help("Upload to Arrowclip and copy a viewing link")
            }
            .disabled(model.duration == nil || model.isBusy)
        }
        .padding(16)
    }
}

private struct PlayerSurface: NSViewRepresentable {
    let view: AVPlayerView

    func makeNSView(context: Context) -> AVPlayerView { view }
    func updateNSView(_ nsView: AVPlayerView, context: Context) {}
}
