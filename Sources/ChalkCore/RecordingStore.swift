import Foundation

/// Metadata written next to each recording as `recording.json`.
public struct RecordingInfo: Codable, Equatable, Sendable {
    public var createdAt: Date
    public var durationSeconds: Double
    public var sourceApp: String
    public var sourceBundleID: String
    public var sourceWindowTitle: String
    public var transcript: String
    public var captureFormat: CaptureFormat?

    public init(createdAt: Date, durationSeconds: Double, sourceApp: String, sourceBundleID: String,
                sourceWindowTitle: String, transcript: String, captureFormat: CaptureFormat? = nil) {
        self.createdAt = createdAt
        self.durationSeconds = durationSeconds
        self.sourceApp = sourceApp
        self.sourceBundleID = sourceBundleID
        self.sourceWindowTitle = sourceWindowTitle
        self.transcript = transcript
        self.captureFormat = captureFormat
    }
}

/// On-disk layout of finished recordings. Other apps (Prefill) read this, so the names are a contract:
///
///     <root>/<yyyyMMdd-HHmmss>/recording.mp4
///                              transcript.txt
///                              contact-sheet.jpg
///                              recording.json
public struct RecordingStore: Sendable {
    public static let videoName = "recording.mp4"
    public static let transcriptName = "transcript.txt"
    public static let contactSheetName = "contact-sheet.jpg"
    public static let infoName = "recording.json"
    public static let keepLatest = 20

    public static var defaultRoot: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Chalk/Recordings", isDirectory: true)
    }

    public let root: URL

    public init(root: URL = RecordingStore.defaultRoot) {
        self.root = root
    }

    public static func folderName(for date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd-HHmmss"
        return f.string(from: date)
    }

    /// Creates a fresh folder for a recording that starts now and returns it.
    public func makeFolder(date: Date = Date()) throws -> URL {
        var name = Self.folderName(for: date)
        var url = root.appendingPathComponent(name, isDirectory: true)
        var n = 2
        while FileManager.default.fileExists(atPath: url.path) {
            name = "\(Self.folderName(for: date))-\(n)"
            url = root.appendingPathComponent(name, isDirectory: true)
            n += 1
        }
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// Writes the transcript, contact sheet and metadata next to an already-written `recording.mp4`.
    public func finish(folder: URL, info: RecordingInfo, contactSheetJPEG: Data) throws {
        try Data(info.transcript.utf8).write(to: folder.appendingPathComponent(Self.transcriptName), options: .atomic)
        try contactSheetJPEG.write(to: folder.appendingPathComponent(Self.contactSheetName), options: .atomic)
        try Self.encoder.encode(info).write(to: folder.appendingPathComponent(Self.infoName), options: .atomic)
    }

    /// Finished recordings, newest first (folders that contain `recording.json`).
    public func recordings() -> [URL] {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else {
            return []
        }
        return items
            .filter { fm.fileExists(atPath: $0.appendingPathComponent(Self.infoName).path) }
            .sorted { $0.lastPathComponent > $1.lastPathComponent }
    }

    public func info(at folder: URL) -> RecordingInfo? {
        guard let data = try? Data(contentsOf: folder.appendingPathComponent(Self.infoName)) else { return nil }
        return try? Self.decoder.decode(RecordingInfo.self, from: data)
    }

    public var nextCaptureFormat: CaptureFormat {
        recordings().first.flatMap { info(at: $0)?.captureFormat } ?? .wide
    }

    /// Deletes all but the newest `keep` finished recordings, plus unfinished folders older than an hour.
    public func prune(keep: Int = RecordingStore.keepLatest) {
        let fm = FileManager.default
        for old in recordings().dropFirst(keep) { try? fm.removeItem(at: old) }
        guard let items = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles]) else {
            return
        }
        for item in items where !fm.fileExists(atPath: item.appendingPathComponent(Self.infoName).path) {
            let created = (try? item.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            if Date().timeIntervalSince(created) > 3600 { try? fm.removeItem(at: item) }
        }
    }

    public static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        e.outputFormatting = [.prettyPrinted, .sortedKeys]
        return e
    }()

    public static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }()
}
