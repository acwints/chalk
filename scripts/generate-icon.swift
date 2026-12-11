// Generates the app icons for macOS and Windows.
//   swift scripts/generate-icon.swift
import AppKit
import CoreGraphics

/// Same mark as `ArrowclipIdentity.draw` in the app: an arrow leaving a record dot.
func drawMark(in tile: CGRect, context ctx: CGContext) {
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: tile.minX + x * tile.width, y: tile.minY + y * tile.height)
    }
    let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
    let dot = 0.09 * tile.width
    ctx.setFillColor(white)
    ctx.setStrokeColor(white)
    ctx.fillEllipse(in: CGRect(x: p(0.305, 0.305).x - dot, y: p(0.305, 0.305).y - dot, width: dot * 2, height: dot * 2))
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.setLineWidth(0.09 * tile.width)
    ctx.move(to: p(0.47, 0.47))
    ctx.addLine(to: p(0.70, 0.70))
    ctx.move(to: p(0.445, 0.70))
    ctx.addLine(to: p(0.70, 0.70))
    ctx.addLine(to: p(0.70, 0.445))
    ctx.strokePath()
}

func render(_ px: Int) -> CGImage {
    let s = CGFloat(px)
    let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    // macOS icon grid: 824/1024 tile, 185.4/1024 corner radius.
    let inset = s * 100 / 1024
    let tile = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let tilePath = CGPath(roundedRect: tile, cornerWidth: s * 185 / 1024, cornerHeight: s * 185 / 1024, transform: nil)

    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.012), blur: s * 0.03, color: CGColor(gray: 0, alpha: 0.35))
    ctx.addPath(tilePath)
    ctx.setFillColor(CGColor(srgbRed: 0.93, green: 0.22, blue: 0.18, alpha: 1))
    ctx.fillPath()
    ctx.restoreGState()

    // The tile is the recorder's ink: the coral every drawing is made in.
    ctx.saveGState()
    ctx.addPath(tilePath)
    ctx.clip()
    let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [
        CGColor(srgbRed: 1.0, green: 0.38, blue: 0.30, alpha: 1),
        CGColor(srgbRed: 0.94, green: 0.22, blue: 0.18, alpha: 1),
    ] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(gradient, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.minY), options: [])

    drawMark(in: tile, context: ctx)
    ctx.restoreGState()
    return ctx.makeImage()!
}

func png(_ image: CGImage) -> Data {
    NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])!
}

func windowsIcon() -> Data {
    let sizes = [16, 32, 48, 256]
    let images = sizes.map { png(render($0)) }
    var data = Data()
    func appendLittleEndian<T: FixedWidthInteger>(_ value: T) {
        withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
    appendLittleEndian(UInt16(0))
    appendLittleEndian(UInt16(1))
    appendLittleEndian(UInt16(sizes.count))
    var offset = 6 + 16 * sizes.count
    for (size, image) in zip(sizes, images) {
        let side = UInt8(truncatingIfNeeded: size) // ICO stores 256px as zero.
        data.append(contentsOf: [side, side, 0, 0])
        appendLittleEndian(UInt16(1))
        appendLittleEndian(UInt16(32))
        appendLittleEndian(UInt32(image.count))
        appendLittleEndian(UInt32(offset))
        offset += image.count
    }
    for image in images { data.append(image) }
    return data
}

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let iconset = root.appendingPathComponent("Resources/Arrowclip.iconset")
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
        try png(render(points * scale)).write(to: iconset.appendingPathComponent(name))
    }
}
try FileManager.default.createDirectory(at: root.appendingPathComponent("design"), withIntermediateDirectories: true)
try png(render(1024)).write(to: root.appendingPathComponent("design/arrowclip-icon.png"))
try windowsIcon().write(to: root.appendingPathComponent("design/arrowclip-icon.ico"))

let iconutil = Process()
iconutil.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
iconutil.arguments = ["-c", "icns", iconset.path, "-o", root.appendingPathComponent("Resources/Arrowclip.icns").path]
try iconutil.run()
iconutil.waitUntilExit()
guard iconutil.terminationStatus == 0 else { exit(iconutil.terminationStatus) }
print("Wrote Arrowclip app icons")
