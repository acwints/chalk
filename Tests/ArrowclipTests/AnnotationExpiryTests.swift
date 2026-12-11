@testable import Arrowclip
import CoreGraphics
import XCTest

final class AnnotationExpiryTests: XCTestCase {
    @MainActor
    func testSpotlightExpiresIndependentlyOfNewerAndActiveDrawings() async throws {
        let state = AnnotatorState()
        let canvas = AnnotatorCanvasView(frame: CGRect(x: 0, y: 0, width: 100, height: 100), state: state)
        let end = CGPoint(x: 20, y: 20)
        let expired = expectation(description: "the spotlight mask clears")
        var spotlight: CGRect?
        var expiryTime: ContinuousClock.Instant?
        let clock = ContinuousClock()
        canvas.onSpotlightChanged = { rect in
            spotlight = rect
            if rect == nil {
                expiryTime = clock.now
                expired.fulfill()
            }
        }

        state.spotlightEnabled = true
        canvas.beginPointerStroke(at: .zero, kind: .rectangle)
        canvas.extendPointerStroke(to: end)
        let releasedAt = clock.now
        canvas.endPointerStroke()
        XCTAssertNotNil(spotlight)
        XCTAssertEqual(state.strokeCount, 1)

        try await clock.sleep(for: .seconds(1))
        canvas.beginPointerStroke(at: .zero, kind: .freehand)
        canvas.extendPointerStroke(to: end)
        canvas.endPointerStroke()
        canvas.beginPointerStroke(at: .zero, kind: .freehand)
        canvas.extendPointerStroke(to: end)

        await fulfillment(of: [expired], timeout: 4)
        XCTAssertGreaterThanOrEqual(releasedAt.duration(to: try XCTUnwrap(expiryTime)), .seconds(3))
        XCTAssertNil(spotlight)
        XCTAssertEqual(state.strokeCount, 1)
        XCTAssertTrue(canvas.isDraggingStroke)

        canvas.undo()
        XCTAssertEqual(state.strokeCount, 0)
        XCTAssertTrue(canvas.isDraggingStroke)
    }
}
