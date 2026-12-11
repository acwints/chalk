import ChalkCore
import CoreGraphics
import XCTest

final class AnnotationTests: XCTestCase {
    func testRectangleUsesOppositeCornersInEitherDirection() {
        let lowerLeft = CGPoint(x: 12, y: 18)
        let upperRight = CGPoint(x: 82, y: 54)
        let expected = CGRect(x: 12, y: 18, width: 70, height: 36)

        for points in [[lowerLeft, upperRight], [upperRight, lowerLeft]] {
            let stroke = AnnotationStroke(points: points, kind: .rectangle)
            XCTAssertEqual(stroke.rectangle, expected)
            XCTAssertTrue(stroke.isComplete)
        }
    }

    func testCollapsedRectangleIsNotSaved() {
        let start = CGPoint(x: 12, y: 18)
        XCTAssertFalse(AnnotationStroke(points: [start], kind: .rectangle).isComplete)
        XCTAssertFalse(AnnotationStroke(points: [start, CGPoint(x: 40, y: 18)], kind: .rectangle).isComplete)
    }

    func testRendererDrawsRectangleEdgesAndLeavesCenterClear() throws {
        let side = 48
        let context = try XCTUnwrap(CGContext(data: nil, width: side, height: side, bitsPerComponent: 8,
                                              bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(),
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        let stroke = AnnotationStroke(points: [CGPoint(x: 8, y: 8), CGPoint(x: 40, y: 40)], kind: .rectangle)
        FrameImages.drawStrokes([stroke], in: context)

        let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        func alpha(_ x: Int, _ y: Int) -> UInt8 { pixels[(y * side + x) * 4 + 3] }

        XCTAssertGreaterThan(alpha(8, 8), 128)
        XCTAssertGreaterThan(alpha(39, 39), 128)
        XCTAssertGreaterThan(alpha(8, 24), 128)
        XCTAssertEqual(alpha(24, 24), 0)
    }
}
