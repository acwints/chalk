import CoreGraphics
import Foundation

public enum VideoGeometry {
    /// Converts an AppKit screen rectangle to ScreenCaptureKit's display-local, top-left coordinates.
    public static func sourceRect(displayFrame: CGRect, captureFrame: CGRect) -> CGRect? {
        let clipped = displayFrame.intersection(captureFrame)
        guard !clipped.isEmpty else { return nil }
        return CGRect(
            x: clipped.minX - displayFrame.minX,
            y: displayFrame.maxY - clipped.maxY,
            width: clipped.width,
            height: clipped.height
        )
    }

    /// Pixel size of the recorded video for a display: its backing size, scaled down to at most `maxWidth`,
    /// with even dimensions (H.264 requires them) and a floor of 320×240.
    public static func size(points: CGSize, scale: CGFloat, maxWidth: CGFloat = 1920) -> (width: Int, height: Int) {
        let rawW = points.width * scale
        let rawH = points.height * scale
        let downscale = rawW > maxWidth ? maxWidth / rawW : 1.0
        let width = max(320, (Int((rawW * downscale).rounded()) / 2) * 2)
        let height = max(240, (Int((rawH * downscale).rounded()) / 2) * 2)
        return (width, height)
    }
}

/// How to try starting the screen stream, in order. Recording the microphone inside the stream gives the
/// video an audio track; if that fails (another app holding the mic, a device error), recording without it
/// still produces a video, and live captions keep their own microphone input.
public enum CaptureAttempt: Equatable, Sendable {
    case withStreamMic
    case withoutStreamMic

    public static func plan(micAuthorized: Bool) -> [CaptureAttempt] {
        micAuthorized ? [.withStreamMic, .withoutStreamMic] : [.withoutStreamMic]
    }

    public var recordsMic: Bool { self == .withStreamMic }
}
