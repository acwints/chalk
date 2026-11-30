import ChalkCore
import CoreGraphics
import XCTest

final class KeyframeSelectorTests: XCTestCase {
    private func thumb(_ value: Float) -> LumaThumbnail {
        LumaThumbnail(pixels: [Float](repeating: value, count: LumaThumbnail.pixelCount))
    }

    func testFirstFrameAlwaysKept() {
        var s = KeyframeSelector<Int>()
        s.offer(at: 0, thumb: thumb(0.2), annotated: false, frame: 0)
        XCTAssertEqual(s.kept.map(\.frame), [0])
    }

    func testUnchangedFramesNotKept() {
        var s = KeyframeSelector<Int>()
        s.offer(at: 0, thumb: thumb(0.2), annotated: false, frame: 0)
        s.offer(at: 1, thumb: thumb(0.2), annotated: false, frame: 1)
        XCTAssertEqual(s.kept.map(\.frame), [0])
    }

    func testSamplingInterval() {
        var s = KeyframeSelector<Int>(minInterval: 0.45)
        XCTAssertTrue(s.wantsSample(at: 0))
        s.offer(at: 0, thumb: thumb(0.2), annotated: false, frame: 0)
        XCTAssertFalse(s.wantsSample(at: 0.3))
        XCTAssertTrue(s.wantsSample(at: 0.45))
    }

    func testEvictionKeepsFirstAndMostRecent() {
        var s = KeyframeSelector<Int>(maxFrames: 6)
        for i in 0..<10 {
            // Alternate brightness so every frame is a scene change.
            s.offer(at: Double(i), thumb: thumb(i % 2 == 0 ? 0.1 : 0.9), annotated: false, frame: i)
        }
        XCTAssertEqual(s.kept.map(\.frame), [0, 6, 7, 8, 9])
    }

    func testAnnotationForcesKeep() {
        var s = KeyframeSelector<Int>()
        s.offer(at: 0, thumb: thumb(0.2), annotated: false, frame: 0)
        s.offer(at: 1, thumb: thumb(0.2), annotated: true, frame: 1)
        XCTAssertEqual(s.kept.map(\.frame), [0, 1])
    }

    func testFinalFrameAddedWhenLaterEnough() {
        var s = KeyframeSelector<Int>(finalFrameGap: 0.4)
        s.offer(at: 0, thumb: thumb(0.2), annotated: false, frame: 0)
        s.offer(at: 2, thumb: thumb(0.2), annotated: false, frame: 2)
        XCTAssertEqual(s.finalize().map(\.frame), [0, 2])
    }

    func testFinalFrameSkippedWhenTooClose() {
        var s = KeyframeSelector<Int>(minInterval: 0.1, finalFrameGap: 0.4)
        s.offer(at: 0, thumb: thumb(0.2), annotated: false, frame: 0)
        s.offer(at: 0.2, thumb: thumb(0.2), annotated: false, frame: 1)
        XCTAssertEqual(s.finalize().map(\.frame), [0])
    }

    func testNeverMoreThanMaxFrames() {
        var s = KeyframeSelector<Int>(maxFrames: 6)
        for i in 0..<40 {
            s.offer(at: Double(i), thumb: thumb(i % 2 == 0 ? 0.1 : 0.9), annotated: false, frame: i)
        }
        s.offer(at: 50, thumb: thumb(0.9), annotated: false, frame: 50)
        XCTAssertEqual(s.finalize().count, 6)
        XCTAssertEqual(s.finalize().first?.frame, 0)
        XCTAssertEqual(s.finalize().last?.frame, 50)
    }

    func testEmptyFinalize() {
        XCTAssertTrue(KeyframeSelector<Int>().finalize().isEmpty)
    }
}

final class TranscriptAccumulatorTests: XCTestCase {
    func testFinalsJoined() {
        var t = TranscriptAccumulator()
        t.final("Hello there.")
        t.final("  How are you?  ")
        XCTAssertEqual(t.text, "Hello there. How are you?")
    }

    func testRepeatedFinalSkipped() {
        var t = TranscriptAccumulator()
        t.final("same")
        t.final("same")
        XCTAssertEqual(t.text, "same")
    }

    func testPendingIncludedUntilFinal() {
        var t = TranscriptAccumulator()
        t.final("First.")
        t.volatile("second half")
        XCTAssertEqual(t.text, "First. second half")
        t.final("Second half.")
        XCTAssertEqual(t.text, "First. Second half.")
    }

    func testEmptyIgnored() {
        var t = TranscriptAccumulator()
        t.final("   ")
        t.volatile("")
        XCTAssertEqual(t.text, "")
    }
}

final class CapturePlanTests: XCTestCase {
    func testRetinaDisplayCappedAt1920() {
        let size = VideoGeometry.size(points: CGSize(width: 1512, height: 982), scale: 2)
        XCTAssertEqual(size.width, 1920)
        XCTAssertEqual(size.height, 1246)
    }

    func testSmallDisplayKeepsSizeWithEvenDimensions() {
        let size = VideoGeometry.size(points: CGSize(width: 1001, height: 701), scale: 1)
        XCTAssertEqual(size.width, 1000)
        XCTAssertEqual(size.height, 700)
    }

    func testFloor() {
        let size = VideoGeometry.size(points: CGSize(width: 100, height: 100), scale: 1)
        XCTAssertEqual(size.width, 320)
        XCTAssertEqual(size.height, 240)
    }

    func testAttemptOrder() {
        XCTAssertEqual(CaptureAttempt.plan(micAuthorized: true), [.withStreamMic, .withoutStreamMic])
        XCTAssertEqual(CaptureAttempt.plan(micAuthorized: false), [.withoutStreamMic])
    }
}
