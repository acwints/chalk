import AppKit

/// Chalk's mark: a single hand-drawn chalk stroke. The same path is used for the app icon
/// (scripts/generate-icon.swift) and the menu bar icon.
enum ChalkIdentity {
    /// The stroke in a unit square, y pointing up.
    static func strokePath(in rect: CGRect) -> CGPath {
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * rect.width, y: rect.minY + y * rect.height)
        }
        let path = CGMutablePath()
        path.move(to: p(0.08, 0.26))
        path.addCurve(to: p(0.60, 0.60), control1: p(0.30, 0.28), control2: p(0.54, 0.40))
        path.addCurve(to: p(0.44, 0.82), control1: p(0.66, 0.78), control2: p(0.54, 0.88))
        path.addCurve(to: p(0.50, 0.40), control1: p(0.30, 0.74), control2: p(0.34, 0.46))
        path.addCurve(to: p(0.92, 0.48), control1: p(0.64, 0.34), control2: p(0.80, 0.38))
        return path
    }

    /// Template image for the status bar; tinted red while recording by the caller.
    static func menuBarIcon() -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: false) { rect in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            ctx.setLineWidth(2.1)
            ctx.setStrokeColor(NSColor.black.cgColor)
            ctx.addPath(strokePath(in: rect.insetBy(dx: 0.5, dy: 1.5)))
            ctx.strokePath()
            return true
        }
        image.isTemplate = true
        return image
    }
}
