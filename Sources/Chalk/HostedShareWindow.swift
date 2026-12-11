import AppKit
import SwiftUI

@MainActor
final class HostedShareWindow: NSObject, NSWindowDelegate {
    private let api = HostedShareAPI()
    private var window: NSWindow?
    private var model: HostedShareModel?

    @discardableResult
    func show(video: URL, createdAt: Date, title: String? = nil, ownedDirectory: URL? = nil) -> Bool {
        guard window?.isVisible != true || model?.video == video else { return false }
        if window?.isVisible != true, model?.video != video || model?.link == nil {
            let model = HostedShareModel(api: api, video: video, createdAt: createdAt, title: title, ownedDirectory: ownedDirectory)
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 440, height: 340),
                styleMask: [.titled, .closable], backing: .buffered, defer: false
            )
            window.title = "Share Recording"
            window.isReleasedWhenClosed = false
            window.delegate = self
            window.contentView = NSHostingView(rootView: HostedShareView(model: model) { [weak window] in
                window?.close()
            })
            window.center()
            self.window = window
            self.model = model
            model.loadWorkspaces()
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    func close() { window?.close() }

    func windowWillClose(_ notification: Notification) {
        guard model?.link == nil || model?.ownedDirectory != nil else { return }
        model?.dismiss()
        model = nil
        window = nil
    }
}

@MainActor
private final class HostedShareModel: ObservableObject {
    enum Step { case loading, signIn, browser, email, code, workspace, uploading, shared }

    @Published private(set) var step: Step = .loading
    @Published private(set) var busy = false
    @Published private(set) var error: String?
    @Published private(set) var workspaces: [HostedWorkspace] = []
    @Published private(set) var draftID: UUID?
    @Published private(set) var link: URL?
    @Published private(set) var copied = false
    @Published private(set) var progress: Double = 0
    @Published private(set) var signInMethods: HostedSignInMethods?
    @Published private(set) var browserCode = ""
    @Published var email = ""
    @Published var code = ""
    @Published var title: String
    @Published var workspaceName = ""
    @Published var selectedWorkspace: UUID?

    let video: URL
    let ownedDirectory: URL?
    private let api: HostedShareAPI
    private var task: Task<Void, Never>?
    private var dismissed = false
    private var draftFile: VideoFile?

    private struct VideoFile: Equatable {
        let byteCount: Int
        let modifiedAt: Date
    }

    init(api: HostedShareAPI, video: URL, createdAt: Date, title: String?, ownedDirectory: URL?) {
        self.api = api
        self.video = video
        self.ownedDirectory = ownedDirectory
        self.title = title ?? "Screen Recording · \(createdAt.formatted(date: .abbreviated, time: .shortened))"
    }

    deinit {
        if let ownedDirectory { try? FileManager.default.removeItem(at: ownedDirectory) }
    }

    func loadWorkspaces() {
        run {
            try await self.refreshWorkspaces()
        }
    }

    func openBrowserSignIn() {
        run {
            let signIn = try await self.api.beginBrowserSignIn()
            try Task.checkCancellation()
            self.browserCode = signIn.userCode
            self.step = .browser
            do {
                guard NSWorkspace.shared.open(signIn.verificationUriComplete) else {
                    throw HostedShareFailure(message: "Could not open your browser. Try again.")
                }
                try await self.api.finishBrowserSignIn(signIn)
                try await self.refreshWorkspaces()
            } catch {
                self.step = .signIn
                throw error
            }
        }
    }

    func sendCode() {
        let email = email.trimmingCharacters(in: .whitespacesAndNewlines)
        run {
            try await self.api.sendCode(email: email)
            try Task.checkCancellation()
            self.email = email
            self.step = .code
        }
    }

    func signIn() {
        let digits = trimmedCode
        run {
            try await self.api.signIn(email: self.email, code: digits)
            self.code = ""
            try await self.refreshWorkspaces()
        }
    }

    func changeEmail() {
        code = ""
        error = nil
        step = .email
    }

    private func refreshWorkspaces() async throws {
        step = .loading
        do {
            let listed = try await api.workspaces()
            try Task.checkCancellation()
            workspaces = listed
            selectedWorkspace = listed.first?.id
            step = .workspace
        } catch let failure as HostedShareFailure where failure.status == 401 {
            let available = try await api.signInMethods()
            try Task.checkCancellation()
            signInMethods = available
            step = available.google || !available.emailCode ? .signIn : .email
        }
    }

    private var trimmedCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }

    var canSignIn: Bool {
        trimmedCode.utf8.count == 6 && trimmedCode.utf8.allSatisfy { (48...57).contains($0) }
    }

    var canUpload: Bool {
        let label = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = workspaceName.trimmingCharacters(in: .whitespacesAndNewlines)
        return (1...200).contains(label.unicodeScalars.count)
            && (selectedWorkspace != nil || (1...100).contains(name.unicodeScalars.count))
    }

    func upload() {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = workspaceName.trimmingCharacters(in: .whitespacesAndNewlines)
        run {
            let file = try self.readVideoFile()
            guard file.byteCount <= HostedShareAPI.maxVideoBytes else {
                throw HostedShareFailure(message: "This recording exceeds the 250 MiB upload limit.")
            }
            if let previous = self.draftFile, previous != file {
                self.discardDraft()
                throw HostedShareFailure(message: "The local recording changed. Start a new upload.")
            }
            self.step = .uploading
            self.progress = 0

            do {
                let id: UUID
                if let draft = self.draftID {
                    id = draft
                } else {
                    let workspace: UUID
                    if let selected = self.selectedWorkspace {
                        workspace = selected
                    } else {
                        let created = try await self.api.createWorkspace(name: name)
                        self.workspaces = [created]
                        self.selectedWorkspace = created.id
                        workspace = created.id
                    }
                    id = try await self.api.createRecording(in: workspace, title: title, byteCount: file.byteCount)
                    self.draftID = id
                    self.draftFile = file
                }
                try await self.api.uploadRecording(id, file: self.video, byteCount: file.byteCount) { [weak self] value in
                    await self?.updateProgress(value)
                }
                guard try self.readVideoFile() == file else {
                    self.discardDraft()
                    throw HostedShareFailure(message: "The local recording changed during upload. Start a new upload.")
                }
                try await self.api.finishRecording(id)
                let link = try await self.api.createShareLink(id)
                try Task.checkCancellation()
                self.draftID = nil
                self.link = link
                self.step = .shared
                self.copyLink()
            } catch let failure as HostedShareFailure where failure.status == 401 {
                self.discardDraft()
                try await self.refreshWorkspaces()
                throw HostedShareFailure(message: "Your session expired. Sign in again to share.")
            } catch {
                self.step = .workspace
                throw error
            }
        }
    }

    private func readVideoFile() throws -> VideoFile {
        var currentVideo = video
        currentVideo.removeAllCachedResourceValues()
        guard let file = try? currentVideo.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .contentModificationDateKey]),
              file.isRegularFile == true, let byteCount = file.fileSize, byteCount > 0,
              let modifiedAt = file.contentModificationDate else {
            throw HostedShareFailure(message: "The local recording is missing.")
        }
        return VideoFile(byteCount: byteCount, modifiedAt: modifiedAt)
    }

    private func updateProgress(_ value: Double) { progress = value }

    func copyLink() {
        guard let link else { return }
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        copied = pasteboard.setString(link.absoluteString, forType: .string)
    }

    func dismiss() {
        dismissed = true
        task?.cancel()
        discardDraft()
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard task == nil else { return }
        busy = true
        error = nil
        task = Task {
            defer {
                busy = false
                task = nil
                if dismissed { discardDraft() }
            }
            do {
                try await operation()
            } catch let failure {
                guard !dismissed else { return }
                error = (failure as? HostedShareFailure)?.message ?? "Could not complete sharing. Try again."
            }
        }
    }

    private func discardDraft() {
        guard let draftID else { return }
        self.draftID = nil
        draftFile = nil
        // The upload task might be cancelled; discarding needs a separate request.
        Task { [api] in try? await api.discardRecording(draftID) }
    }
}

private struct HostedShareView: View {
    @ObservedObject var model: HostedShareModel
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Group {
                switch model.step {
                case .loading:
                    if model.busy { ProgressView("Loading Workspace…") }
                case .signIn:
                    if model.signInMethods?.google == true {
                        Text("Sign in to upload this recording and copy a viewing link.")
                        if model.signInMethods?.emailCode == true {
                            Button("Use an Email Code", action: model.changeEmail)
                                .disabled(model.busy)
                        }
                    } else {
                        Text("Hosted sign-in is currently unavailable. Try again later.")
                    }
                case .browser:
                    ProgressView("Waiting for Browser Sign In…")
                    LabeledContent("Connection Code", value: model.browserCode)
                        .monospacedDigit()
                        .textSelection(.enabled)
                    Text("Match this code in your browser before connecting.")
                        .foregroundStyle(.secondary)
                case .email:
                    TextField("Email", text: $model.email)
                        .textContentType(.emailAddress)
                        .disabled(model.busy)
                case .code:
                    SecureField("Sign-In Code", text: $model.code)
                        .textContentType(.oneTimeCode)
                        .disabled(model.busy)
                    Button("Change Email", action: model.changeEmail)
                        .disabled(model.busy)
                case .workspace:
                    shareDetails
                case .uploading:
                    ProgressView(model.progress < 1 ? "Uploading video…" : "Creating viewing link…",
                                 value: model.progress, total: 1)
                    Text(model.title).lineLimit(2).foregroundStyle(.secondary)
                case .shared:
                    Text(model.copied ? "Link Copied" : "Viewing Link")
                        .font(.headline)
                    if let link = model.link {
                        Text(link.absoluteString)
                            .font(.callout.monospaced())
                            .lineLimit(2)
                            .textSelection(.enabled)
                    }
                }
            }
            if let error = model.error {
                Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            HStack {
                Spacer()
                Button(model.step == .shared ? "Done" : "Cancel", action: close)
                    .keyboardShortcut(.cancelAction)
                primaryButton
            }
        }
        .padding(24)
        .frame(minWidth: 400, minHeight: 240)
    }

    private var shareDetails: some View {
        Group {
            TextField("Recording Title", text: $model.title)
            if model.workspaces.isEmpty {
                TextField("New Workspace Name", text: $model.workspaceName)
            } else if model.workspaces.count == 1, let workspace = model.workspaces.first {
                LabeledContent("Workspace", value: workspace.name)
            } else {
                ScrollView {
                    Picker("Workspace", selection: $model.selectedWorkspace) {
                        ForEach(model.workspaces) { workspace in
                            Text(workspace.name).tag(Optional(workspace.id))
                        }
                    }
                    .pickerStyle(.radioGroup)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 118)
            }
            Text("Arrowclip will upload this video. Anyone with the viewing link can watch it.")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .disabled(model.busy || model.draftID != nil)
    }

    @ViewBuilder
    private var primaryButton: some View {
        switch model.step {
        case .signIn:
            if model.signInMethods?.google == true {
                Button("Sign In with Google", action: model.openBrowserSignIn)
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.busy)
            } else {
                Button("Retry", action: model.loadWorkspaces)
                    .disabled(model.busy)
            }
        case .email:
            Button("Email Sign-In Code", action: model.sendCode)
                .keyboardShortcut(.defaultAction)
                .disabled(model.busy || !model.email.contains("@"))
        case .code:
            Button("Sign In", action: model.signIn)
                .keyboardShortcut(.defaultAction)
                .disabled(model.busy || !model.canSignIn)
        case .workspace:
            Button(model.draftID == nil ? "Upload and Copy Link" : "Retry and Copy Link", action: model.upload)
                .keyboardShortcut(.defaultAction)
                .disabled(model.busy || !model.canUpload)
        case .shared:
            Button("Copy Link", action: model.copyLink)
                .keyboardShortcut(.defaultAction)
        case .loading:
            if model.error != nil {
                Button("Retry", action: model.loadWorkspaces)
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.busy)
            }
        case .browser, .uploading:
            EmptyView()
        }
    }
}
