// Renders the macOS app icon iconset: the Windows icon (black pixel "F" on white) on an Apple-grid squircle.
// Usage: AppIcon <output.iconset directory>
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Geometry measured from build/icon.ico (256 px layer, origin top-left).
let sourceSize = 256.0
let glyph: [(Double, Double)] = [
  (44, 44), (214, 44), (214, 96), (98, 96), (98, 121), (181, 121), (181, 173), (98, 173), (98, 214), (44, 214),
]
// Apple icon grid: 824 px body centred in a 1024 px canvas.
let canvas = 1024.0
let body = 824.0
let inset = (canvas - body) / 2

func squircle(_ rect: CGRect) -> CGPath {
  // Superellipse |x|^5 + |y|^5 = 1 approximates Apple's continuous corners.
  let path = CGMutablePath()
  let n = 5.0
  let steps = 360
  for i in 0...steps {
    let t = Double(i) / Double(steps) * 2 * .pi
    let c = cos(t), s = sin(t)
    let x = Double(rect.midX) + Double(rect.width) / 2 * copysign(pow(abs(c), 2 / n), c)
    let y = Double(rect.midY) + Double(rect.height) / 2 * copysign(pow(abs(s), 2 / n), s)
    if i == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
  }
  path.closeSubpath()
  return path
}

func render(pixels: Int) -> CGImage {
  let space = CGColorSpace(name: CGColorSpace.sRGB)!
  let ctx = CGContext(
    data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0, space: space,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.interpolationQuality = .high
  ctx.scaleBy(x: Double(pixels) / canvas, y: Double(pixels) / canvas)
  let shape = squircle(CGRect(x: inset, y: inset, width: body, height: body))

  // Apple's template shadow: soft, 12 px down, 50% black.
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 24, color: CGColor(gray: 0, alpha: 0.5))
  ctx.setFillColor(CGColor(gray: 1, alpha: 1))
  ctx.addPath(shape)
  ctx.fillPath()
  ctx.restoreGState()

  let k = body / sourceSize
  ctx.setFillColor(CGColor(gray: 0, alpha: 1))
  for (i, p) in glyph.enumerated() {
    let pt = CGPoint(x: inset + p.0 * k, y: canvas - inset - p.1 * k)
    if i == 0 { ctx.move(to: pt) } else { ctx.addLine(to: pt) }
  }
  ctx.fillPath()
  return ctx.makeImage()!
}

func writePNG(_ image: CGImage, to url: URL) {
  let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, image, nil)
  guard CGImageDestinationFinalize(dest) else { fatalError("cannot write \(url.path)") }
}

guard CommandLine.arguments.count == 2 else { fatalError("usage: AppIcon <output.iconset>") }
let out = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
  writePNG(render(pixels: base), to: out.appendingPathComponent("icon_\(base)x\(base).png"))
  writePNG(render(pixels: base * 2), to: out.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
}
