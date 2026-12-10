import AppKit

/// Arrowclip's hand-drawn arrow. The same path is used for the app icon
/// (scripts/generate-icon.swift) and the menu bar icon.
enum ArrowclipIdentity {
    /// The stroke in a unit square, y pointing up.
    static func strokePath(in rect: CGRect) -> CGPath {
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * rect.width, y: rect.minY + y * rect.height)
        }
        let path = CGMutablePath()
        path.move(to: p(0.14, 0.19))
        path.addQuadCurve(to: p(0.82, 0.79), control: p(0.53, 0.29))
        path.move(to: p(0.45, 0.77))
        path.addLine(to: p(0.82, 0.79))
        path.addLine(to: p(0.79, 0.42))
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
