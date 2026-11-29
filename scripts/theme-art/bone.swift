// bone: cut skeleton figures out of old prints and recolour them in Marrow's bone duotone.
//   bone cut  <in> <out.png> [--crop x,y,w,h (0..1, top-left)] [--mode duo|ink|keep] [--inst all|largest|1,2]
//             [--maxw 360] [--maxh 440] [--ink RRGGBB] [--paper RRGGBB] [--mask vision|none] [--grow N]
//   bone sheet <out.png> <cols> <img...>      (contact sheet with file names, for looking at candidates)
import AppKit
import CoreImage
import Foundation
import Vision

func fail(_ s: String) -> Never { FileHandle.standardError.write((s + "\n").data(using: .utf8)!); exit(1) }

func loadCG(_ path: String) -> CGImage {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("cannot read \(path)") }
  return img
}

func savePNG(_ img: CGImage, _ path: String) {
  guard let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, "public.png" as CFString, 1, nil) else { fail("cannot write") }
  CGImageDestinationAddImage(dst, img, nil)
  CGImageDestinationFinalize(dst)
}

/// RGBA8 premultiplied-free buffer
struct Bitmap {
  var w: Int, h: Int, px: [UInt8]
  init(w: Int, h: Int) { self.w = w; self.h = h; px = [UInt8](repeating: 0, count: w * h * 4) }
  init(_ cg: CGImage) {
    w = cg.width; h = cg.height; px = [UInt8](repeating: 0, count: w * h * 4)
    let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)) // flatten any transparency onto paper
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
  }
  func cgImage() -> CGImage {
    var copy = px
    // premultiply for CGContext
    for i in stride(from: 0, to: copy.count, by: 4) {
      let a = Int(copy[i + 3])
      copy[i] = UInt8(Int(copy[i]) * a / 255); copy[i + 1] = UInt8(Int(copy[i + 1]) * a / 255); copy[i + 2] = UInt8(Int(copy[i + 2]) * a / 255)
    }
    let ctx = CGContext(data: &copy, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    return ctx.makeImage()!
  }
}

func hex(_ s: String) -> (Double, Double, Double) {
  let v = Int(s, radix: 16) ?? 0
  return (Double((v >> 16) & 255), Double((v >> 8) & 255), Double(v & 255))
}

func resized(_ cg: CGImage, maxW: Int, maxH: Int) -> CGImage {
  let s = min(1.0, min(Double(maxW) / Double(cg.width), Double(maxH) / Double(cg.height)))
  let w = max(1, Int(Double(cg.width) * s)), h = max(1, Int(Double(cg.height) * s))
  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.interpolationQuality = .high
  ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
  return ctx.makeImage()!
}

func cut(_ args: [String]) {
  guard args.count >= 2 else { fail("usage") }
  var opts: [String: String] = [:]
  var i = 2
  while i < args.count { opts[String(args[i].dropFirst(2))] = i + 1 < args.count ? args[i + 1] : ""; i += 2 }
  var cg = loadCG(args[0])
  if let c = opts["crop"] {
    let v = c.split(separator: ",").map { Double($0)! }
    let r = CGRect(x: v[0] * Double(cg.width), y: v[1] * Double(cg.height), width: v[2] * Double(cg.width), height: v[3] * Double(cg.height)).integral
    cg = cg.cropping(to: r)!
  }
  var bm = Bitmap(cg)
  let W = bm.w, H = bm.h
  // ---- mask
  var mask = [Float](repeating: 1, count: W * H)
  if opts["mask"] == "alpha" {
    var a = [UInt8](repeating: 0, count: W * H * 4)
    let actx = CGContext(data: &a, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4,
                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    actx.draw(cg, in: CGRect(x: 0, y: 0, width: W, height: H))
    for k in 0..<(W * H) { mask[k] = Float(a[k * 4 + 3]) / 255 }
  } else if (opts["mask"] ?? "vision") == "vision" {
    let req = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do { try handler.perform([req]) } catch { fail("vision: \(error)") }
    guard let obs = req.results?.first else { fail("vision: no foreground found") }
    var inst = obs.allInstances
    let which = opts["inst"] ?? "all"
    if which != "all" {
      if which == "largest" {
        // pick the instance with the most pixels
        var best = 0, bestN = -1
        for k in obs.allInstances {
          let pb = try! obs.generateScaledMaskForImage(forInstances: IndexSet(integer: k), from: handler)
          CVPixelBufferLockBaseAddress(pb, .readOnly)
          let bp = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: Float.self)
          let n = (0..<(CVPixelBufferGetHeight(pb) * CVPixelBufferGetBytesPerRow(pb) / 4)).reduce(0) { $0 + (bp[$1] > 0.5 ? 1 : 0) }
          CVPixelBufferUnlockBaseAddress(pb, .readOnly)
          if n > bestN { bestN = n; best = k }
        }
        inst = IndexSet(integer: best)
      } else {
        inst = IndexSet(which.split(separator: ",").map { Int($0)! })
      }
    }
    FileHandle.standardError.write("instances: \(obs.allInstances.map { $0 }) using \(inst.map { $0 })\n".data(using: .utf8)!)
    let pb = try! obs.generateScaledMaskForImage(forInstances: inst, from: handler)
    CVPixelBufferLockBaseAddress(pb, .readOnly)
    let mw = CVPixelBufferGetWidth(pb), mh = CVPixelBufferGetHeight(pb), rb = CVPixelBufferGetBytesPerRow(pb) / 4
    let bp = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: Float.self)
    for y in 0..<H { for x in 0..<W {
      let mx = min(mw - 1, x * mw / W), my = min(mh - 1, y * mh / H)
      mask[y * W + x] = bp[my * rb + mx]
    } }
    CVPixelBufferUnlockBaseAddress(pb, .readOnly)
  }
  // optional dilation of the mask (keeps thin outer lines)
  if let g = Int(opts["grow"] ?? "0"), g > 0 {
    var m2 = mask
    for y in 0..<H { for x in 0..<W {
      var mx: Float = 0
      for dy in -g...g { for dx in -g...g {
        let yy = y + dy, xx = x + dx
        if yy >= 0, yy < H, xx >= 0, xx < W { mx = max(mx, mask[yy * W + xx]) }
      } }
      m2[y * W + x] = mx
    } }
    mask = m2
  }
  // ---- luminance levels inside the mask
  var lum = [Double](repeating: 0, count: W * H)
  var hist = [Int](repeating: 0, count: 256)
  for k in 0..<(W * H) {
    let r = Double(bm.px[k * 4]), g = Double(bm.px[k * 4 + 1]), b = Double(bm.px[k * 4 + 2])
    let l = 0.299 * r + 0.587 * g + 0.114 * b
    lum[k] = l
    if mask[k] > 0.5 { hist[Int(l)] += 1 }
  }
  let total = hist.reduce(0, +)
  func pct(_ p: Double) -> Double { var acc = 0; for v in 0..<256 { acc += hist[v]; if Double(acc) >= p * Double(total) { return Double(v) } }; return 255 }
  let lo = Double(opts["lo"] ?? "") ?? pct(0.04), hi = Double(opts["hi"] ?? "") ?? pct(0.80)
  FileHandle.standardError.write("levels lo=\(lo) hi=\(hi)\n".data(using: .utf8)!)
  let mode = opts["mode"] ?? "duo"
  let ink = hex(opts["ink"] ?? "2a0f45"), paper = hex(opts["paper"] ?? "f4eefb")
  for k in 0..<(W * H) {
    let t = max(0, min(1, (lum[k] - lo) / max(1, hi - lo)))
    var a = Double(mask[k])
    var c: (Double, Double, Double)
    switch mode {
    case "ink": // lines only, bone coloured, paper transparent
      c = paper; a *= 1 - t
    case "keep":
      c = (Double(bm.px[k * 4]), Double(bm.px[k * 4 + 1]), Double(bm.px[k * 4 + 2]))
    default:
      c = (ink.0 + (paper.0 - ink.0) * t, ink.1 + (paper.1 - ink.1) * t, ink.2 + (paper.2 - ink.2) * t)
    }
    bm.px[k * 4] = UInt8(max(0, min(255, c.0))); bm.px[k * 4 + 1] = UInt8(max(0, min(255, c.1))); bm.px[k * 4 + 2] = UInt8(max(0, min(255, c.2)))
    bm.px[k * 4 + 3] = UInt8(max(0, min(255, a * 255)))
  }
  // ---- trim to the alpha bounding box
  var x0 = W, y0 = H, x1 = -1, y1 = -1
  for y in 0..<H { for x in 0..<W where bm.px[(y * W + x) * 4 + 3] > 24 { x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y) } }
  guard x1 >= x0 else { fail("empty mask") }
  let pad = 2
  let rect = CGRect(x: max(0, x0 - pad), y: max(0, y0 - pad), width: min(W, x1 + pad + 1) - max(0, x0 - pad), height: min(H, y1 + pad + 1) - max(0, y0 - pad))
  let out = bm.cgImage().cropping(to: rect)!
  savePNG(resized(out, maxW: Int(opts["maxw"] ?? "360")!, maxH: Int(opts["maxh"] ?? "440")!), args[1])
}

func sheet(_ args: [String]) {
  let out = args[0], cols = Int(args[1])!, files = Array(args[2...])
  let cell = 260, label = 22
  let rows = (files.count + cols - 1) / cols
  let W = cols * cell, H = rows * (cell + label)
  let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.setFillColor(CGColor(red: 0.12, green: 0.07, blue: 0.18, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
  let ns = NSGraphicsContext(cgContext: ctx, flipped: false)
  NSGraphicsContext.current = ns
  for (n, f) in files.enumerated() {
    let img = resized(loadCG(f), maxW: cell - 10, maxH: cell - 10)
    let cx = (n % cols) * cell, cy = H - (n / cols + 1) * (cell + label)
    ctx.draw(img, in: CGRect(x: cx + (cell - img.width) / 2, y: cy + label + (cell - img.height) / 2, width: img.width, height: img.height))
    let name = (f as NSString).lastPathComponent as NSString
    name.draw(at: NSPoint(x: cx + 6, y: cy + 3), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 15), .foregroundColor: NSColor.white])
  }
  savePNG(ctx.makeImage()!, out)
}

let argv = Array(CommandLine.arguments.dropFirst())
guard let cmd = argv.first else { fail("bone cut|sheet") }
if cmd == "cut" { cut(Array(argv.dropFirst())) } else if cmd == "sheet" { sheet(Array(argv.dropFirst())) } else { fail("unknown") }
