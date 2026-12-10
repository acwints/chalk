// Generates the app icons for macOS and Windows.
//   swift scripts/generate-icon.swift
import AppKit
import CoreGraphics

/// Same stroke as `ArrowclipIdentity.strokePath` in the app.
func strokePath(in rect: CGRect) -> CGPath {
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
    ctx.setFillColor(CGColor(srgbRed: 0.16, green: 0.22, blue: 0.21, alpha: 1))
    ctx.fillPath()
    ctx.restoreGState()

    // Slate gradient.
    ctx.saveGState()
    ctx.addPath(tilePath)
    ctx.clip()
    let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [
        CGColor(srgbRed: 0.22, green: 0.30, blue: 0.29, alpha: 1),
        CGColor(srgbRed: 0.12, green: 0.17, blue: 0.17, alpha: 1),
    ] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(gradient, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.minY), options: [])

    // Offset passes give the edge a hand-drawn texture.
    let strokeRect = tile.insetBy(dx: tile.width * 0.08, dy: tile.height * 0.12)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    let width = s * 0.062
    var seed: UInt64 = 7
    func rand() -> CGFloat {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        return CGFloat(seed >> 33) / CGFloat(UInt32.max >> 1) - 0.5
    }
    for pass in 0..<10 {
        let dx = rand() * width * 0.35
        let dy = rand() * width * 0.35
        ctx.saveGState()
        ctx.translateBy(x: dx, y: dy)
        ctx.addPath(strokePath(in: strokeRect))
        ctx.setLineWidth(width * (pass == 0 ? 1.0 : 0.8))
        ctx.setStrokeColor(CGColor(srgbRed: 0.96, green: 0.96, blue: 0.93, alpha: pass == 0 ? 0.9 : 0.16))
        ctx.strokePath()
        ctx.restoreGState()
    }
    // Paper-like grain.
    for _ in 0..<(px / 6) {
        let x = tile.minX + (rand() + 0.5) * tile.width
        let y = tile.minY + (rand() + 0.5) * tile.height * 0.4
        let r = max(0.5, s * 0.002 * (rand() + 0.7))
        ctx.setFillColor(CGColor(gray: 1, alpha: 0.10))
        ctx.fillEllipse(in: CGRect(x: x, y: y, width: r, height: r))
    }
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
