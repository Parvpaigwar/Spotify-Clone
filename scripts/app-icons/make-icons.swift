// Marrow alternate app icons: generates every Android launcher file + the website's tab icons from theme art.
//
//   swiftc -O scripts/app-icons/make-icons.swift -o <scratch>/make-icons
//   <scratch>/make-icons <repo root>
//
// No installs: Swift + CoreGraphics/ImageIO ship with macOS (WebP decoding needs macOS 11+).
// Writes, for each icon in ICONS below (the "default" icon keeps the hand-made files that already exist):
//   (mipmaps are .webp when cwebp is installed, else .png)
//   frontend/android/app/src/main/res/mipmap-<density>/ic_launcher_<id>.png             legacy square (rounded), Android 7.1-
//   frontend/android/app/src/main/res/mipmap-<density>/ic_launcher_<id>_round.png       legacy round
//   frontend/android/app/src/main/res/mipmap-<density>/ic_launcher_<id>_foreground.png  adaptive foreground (108 dp)
//   frontend/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_<id>(_round).xml    adaptive icon (Android 8+)
//   frontend/android/app/src/main/res/values/marrow_icons.xml                            background colours
//   public/icons/app/<id>-192.png + <id>-64.png                                          picker preview + tab favicon
// for every icon including "default" (its web files are cut from the existing ic_launcher.png).
// Adding an icon: add a line to ICONS, run this, add the alias in AndroidManifest.xml + MarrowIconPlugin.ICONS +
// frontend/src/app/core/app-icons.ts (see Claude.md "Alternate app icons").

import AppKit
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

struct IconSpec {
    let id: String
    let source: String          // repo-relative
    let crop: CGRect            // fractions of the source, top-left origin
    let background: (CGFloat, CGFloat, CGFloat)   // 0…255
    let backgroundEdge: (CGFloat, CGFloat, CGFloat) // radial gradient outer colour (legacy + web icons)
    let scale: CGFloat          // art size inside the 66 dp safe circle (1 = touches it)
    var fade: Bool = false      // fade the art's bottom edge out (for figures cut off by the crop)
}

let ICONS: [IconSpec] = [
    IconSpec(id: "pink", source: "public/theme/pinkskull.png", crop: CGRect(x: 0, y: 0, width: 1, height: 0.74),
             background: (58, 10, 48), backgroundEdge: (22, 4, 20), scale: 1.12, fade: true),
    IconSpec(id: "shades", source: "public/theme/pins/sunglasses-headphones.webp", crop: CGRect(x: 0.02, y: 0, width: 0.96, height: 0.56),
             background: (232, 124, 52), backgroundEdge: (150, 52, 24), scale: 1.08),
    IconSpec(id: "boombox", source: "public/theme/boombox.png", crop: CGRect(x: 0, y: 0, width: 1, height: 0.62),
             background: (24, 40, 10), backgroundEdge: (8, 16, 4), scale: 1.14, fade: true),
    IconSpec(id: "vinyl", source: "public/theme/pins/vinyl-skull.webp", crop: CGRect(x: 0, y: 0, width: 1, height: 1),
             background: (238, 230, 214), backgroundEdge: (196, 184, 160), scale: 1.0),
    IconSpec(id: "walkman", source: "public/theme/walkman.png", crop: CGRect(x: 0, y: 0, width: 1, height: 0.62),
             background: (92, 52, 140), backgroundEdge: (36, 14, 62), scale: 0.98, fade: true),
]

let DENSITIES: [(String, CGFloat)] = [("mdpi", 1), ("hdpi", 1.5), ("xhdpi", 2), ("xxhdpi", 3), ("xxxhdpi", 4)]

let root = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : FileManager.default.currentDirectoryPath
let res = root + "/frontend/android/app/src/main/res"
let web = root + "/public/icons/app"

func loadImage(_ path: String) -> CGImage {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fatalError("cannot read \(path)") }
    return img
}

func context(_ size: Int) -> CGContext {
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.interpolationQuality = .high
    ctx.setShouldAntialias(true)
    return ctx
}

func save(_ ctx: CGContext, _ path: String) {
    let url = URL(fileURLWithPath: path)
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    if !CGImageDestinationFinalize(dest) { fatalError("cannot write \(path)") }
}

func color(_ c: (CGFloat, CGFloat, CGFloat)) -> CGColor {
    CGColor(srgbRed: c.0 / 255, green: c.1 / 255, blue: c.2 / 255, alpha: 1)
}

/// The cropped art, trimmed to its visible pixels so every icon is centred on the figure.
func croppedArt(_ spec: IconSpec) -> CGImage {
    let img = loadImage(root + "/" + spec.source)
    let w = CGFloat(img.width), h = CGFloat(img.height)
    let rect = CGRect(x: spec.crop.minX * w, y: spec.crop.minY * h, width: spec.crop.width * w, height: spec.crop.height * h).integral
    let cut = img.cropping(to: rect)!
    // trim transparent borders
    let cw = cut.width, ch = cut.height
    let ctx = CGContext(data: nil, width: cw, height: ch, bitsPerComponent: 8, bytesPerRow: cw * 4,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.draw(cut, in: CGRect(x: 0, y: 0, width: cw, height: ch))
    let px = ctx.data!.bindMemory(to: UInt8.self, capacity: cw * ch * 4)
    var minX = cw, minY = ch, maxX = -1, maxY = -1
    for y in 0..<ch { for x in 0..<cw where px[(y * cw + x) * 4 + 3] > 24 {
        minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
    } }
    if maxX < 0 { return cut }
    // bitmap rows are top-down in memory for this context
    return cut.cropping(to: CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)) ?? cut
}

/// Draws the art centred in a box of `box` px (square) whose centre is the canvas centre.
func drawArt(_ ctx: CGContext, _ art: CGImage, canvas: CGFloat, box: CGFloat, fade: Bool = false) {
    let aw = CGFloat(art.width), ah = CGFloat(art.height)
    let k = min(box / aw, box / ah)
    let w = aw * k, h = ah * k
    let rect = CGRect(x: (canvas - w) / 2, y: (canvas - h) / 2, width: w, height: h)
    if !fade { ctx.draw(art, in: rect); return }
    ctx.beginTransparencyLayer(auxiliaryInfo: nil)
    ctx.draw(art, in: rect)
    ctx.setBlendMode(.destinationIn)
    let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
                          colors: [CGColor(gray: 0, alpha: 0), CGColor(gray: 0, alpha: 1)] as CFArray, locations: [0, 1])!
    ctx.saveGState()
    ctx.clip(to: rect)
    // CoreGraphics y grows upwards: the art's bottom edge is rect.minY
    ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: rect.minY), end: CGPoint(x: 0, y: rect.minY + h * 0.22),
                           options: [.drawsAfterEndLocation])
    ctx.restoreGState()
    ctx.endTransparencyLayer()
}

func background(_ ctx: CGContext, _ spec: IconSpec, size: CGFloat) {
    let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [color(spec.background), color(spec.backgroundEdge)] as CFArray, locations: [0, 1])!
    ctx.drawRadialGradient(grad, startCenter: CGPoint(x: size / 2, y: size * 0.58), startRadius: 0,
                           endCenter: CGPoint(x: size / 2, y: size / 2), endRadius: size * 0.75, options: [.drawsAfterEndLocation])
}

/// Legacy / web icon: rounded square or circle with background + art.
func legacy(_ spec: IconSpec, _ art: CGImage, size: Int, round: Bool) -> CGContext {
    let ctx = context(size)
    let s = CGFloat(size)
    let inset = round ? s * 0.04 : s * 0.06
    let r = CGRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let path = round ? CGPath(ellipseIn: r, transform: nil) : CGPath(roundedRect: r, cornerWidth: r.width * 0.2, cornerHeight: r.width * 0.2, transform: nil)
    ctx.saveGState()
    ctx.addPath(path); ctx.clip()
    background(ctx, spec, size: s)
    drawArt(ctx, art, canvas: s, box: r.width * (round ? 0.70 : 0.78) * spec.scale, fade: spec.fade)
    ctx.restoreGState()
    return ctx
}

/// Adaptive foreground: 108 dp canvas, art inside the 66 dp safe zone (masks crop to as little as a 66 dp circle).
func foreground(_ art: CGImage, size: Int, spec: IconSpec) -> CGContext {
    let ctx = context(size)
    let s = CGFloat(size)
    drawArt(ctx, art, canvas: s, box: s * (66.0 / 108.0) * 0.86 * spec.scale, fade: spec.fade)
    return ctx
}

/// Android mipmaps as lossy WebP (Android 4.3+ reads it; ~4x smaller than PNG) when cwebp is on this Mac, else PNG.
let cwebp = ["/opt/homebrew/bin/cwebp", "/usr/local/bin/cwebp"].first { FileManager.default.isExecutableFile(atPath: $0) }
func saveMipmap(_ ctx: CGContext, _ pathNoExt: String) {
    let png = pathNoExt + ".png", webp = pathNoExt + ".webp"
    try? FileManager.default.removeItem(atPath: webp)
    save(ctx, png)
    guard let cwebp else { return }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: cwebp)
    p.arguments = ["-quiet", "-q", "90", "-alpha_q", "100", "-m", "6", png, "-o", webp]
    try? p.run(); p.waitUntilExit()
    if p.terminationStatus == 0 { try? FileManager.default.removeItem(atPath: png) } // never both: duplicate resource
}

var colorsXml = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!-- Generated by scripts/app-icons/make-icons.swift: alternate app icon backgrounds -->\n<resources>\n"

for spec in ICONS {
    let art = croppedArt(spec)
    for (d, k) in DENSITIES {
        let dir = res + "/mipmap-" + d
        saveMipmap(legacy(spec, art, size: Int(48 * k), round: false), dir + "/ic_launcher_\(spec.id)")
        saveMipmap(legacy(spec, art, size: Int(48 * k), round: true), dir + "/ic_launcher_\(spec.id)_round")
        saveMipmap(foreground(art, size: Int(108 * k), spec: spec), dir + "/ic_launcher_\(spec.id)_foreground")
    }
    let adaptive = """
    <?xml version="1.0" encoding="utf-8"?>
    <!-- Generated by scripts/app-icons/make-icons.swift -->
    <adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
        <background android:drawable="@color/ic_launcher_\(spec.id)_background"/>
        <foreground android:drawable="@mipmap/ic_launcher_\(spec.id)_foreground"/>
    </adaptive-icon>

    """
    try! FileManager.default.createDirectory(atPath: res + "/mipmap-anydpi-v26", withIntermediateDirectories: true)
    try! adaptive.write(toFile: res + "/mipmap-anydpi-v26/ic_launcher_\(spec.id).xml", atomically: true, encoding: .utf8)
    try! adaptive.write(toFile: res + "/mipmap-anydpi-v26/ic_launcher_\(spec.id)_round.xml", atomically: true, encoding: .utf8)
    let b = spec.background
    colorsXml += String(format: "    <color name=\"ic_launcher_%@_background\">#%02X%02X%02X</color>\n", spec.id, Int(b.0), Int(b.1), Int(b.2))
    save(legacy(spec, art, size: 192, round: false), web + "/\(spec.id)-192.png")
    save(legacy(spec, art, size: 64, round: false), web + "/\(spec.id)-64.png")
    print("icon \(spec.id): ok")
}
colorsXml += "</resources>\n"
try! colorsXml.write(toFile: res + "/values/marrow_icons.xml", atomically: true, encoding: .utf8)

// The default icon's web files = the existing launcher icon (hand-made, kept as it is on Android).
func resized(_ path: String, _ size: Int) -> CGContext {
    let img = loadImage(path)
    let ctx = context(size)
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: size, height: size))
    return ctx
}
save(resized(res + "/mipmap-xxxhdpi/ic_launcher.png", 192), web + "/default-192.png")
save(resized(res + "/mipmap-xxxhdpi/ic_launcher.png", 64), web + "/default-64.png")
print("icon default: web files ok")
