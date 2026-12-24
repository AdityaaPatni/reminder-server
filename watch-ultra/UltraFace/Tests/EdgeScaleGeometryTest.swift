import Foundation

typealias CGFloat = Double
struct CGPoint { var x: CGFloat; var y: CGFloat }
struct CGVector { var dx: CGFloat; var dy: CGFloat }
struct Sample { let point: CGPoint; let normal: CGVector }

func arcSample(center: CGPoint, r: CGFloat, a: CGFloat) -> Sample {
    let pt = CGPoint(x: center.x + cos(a) * r, y: center.y + sin(a) * r)
    return Sample(point: pt, normal: CGVector(dx: -cos(a), dy: -sin(a)))
}

// Verbatim copy of EdgeScale.sample(_:inset:w:h:r:sw:sh:arc:)
func sample(_ d: CGFloat, inset: CGFloat, w: CGFloat, h: CGFloat, r: CGFloat,
            sw: CGFloat, sh: CGFloat, arc: CGFloat) -> Sample? {
    let x0 = inset, y0 = inset
    var t = d
    if t < sw { return Sample(point: CGPoint(x: x0 + r + t, y: y0), normal: CGVector(dx: 0, dy: 1)) }
    t -= sw
    if t < arc { let a = -Double.pi/2 + (t/arc) * (Double.pi/2)
        return arcSample(center: CGPoint(x: x0 + w - r, y: y0 + r), r: r, a: a) }
    t -= arc
    if t < sh { return Sample(point: CGPoint(x: x0 + w, y: y0 + r + t), normal: CGVector(dx: -1, dy: 0)) }
    t -= sh
    if t < arc { let a = (t/arc) * (Double.pi/2)
        return arcSample(center: CGPoint(x: x0 + w - r, y: y0 + h - r), r: r, a: a) }
    t -= arc
    if t < sw { return Sample(point: CGPoint(x: x0 + w - r - t, y: y0 + h), normal: CGVector(dx: 0, dy: -1)) }
    t -= sw
    if t < arc { let a = Double.pi/2 + (t/arc) * (Double.pi/2)
        return arcSample(center: CGPoint(x: x0 + r, y: y0 + h - r), r: r, a: a) }
    t -= arc
    if t < sh { return Sample(point: CGPoint(x: x0, y: y0 + h - r - t), normal: CGVector(dx: 1, dy: 0)) }
    t -= sh
    if t < arc { let a = Double.pi + (t/arc) * (Double.pi/2)
        return arcSample(center: CGPoint(x: x0 + r, y: y0 + r), r: r, a: a) }
    return nil
}

func clampv(_ v: CGFloat, _ lo: CGFloat, _ hi: CGFloat) -> CGFloat { min(max(v, lo), hi) }

// Run across every real Apple Watch screen size.
let sizes: [(String, CGFloat, CGFloat)] = [
    ("40mm", 324, 394), ("44mm", 368, 448), ("41mm", 352, 430),
    ("45mm", 396, 484), ("42mm S10", 374, 446), ("46mm S10", 416, 496),
    ("49mm Ultra", 410, 502),
]
var worstOutline = 0.0, worstNormal = 0.0, nilCount = 0, total = 0
let inset: CGFloat = 7, count = 124

for (name, W, H) in sizes {
    let w = W - inset*2, h = H - inset*2
    let r = min(W * 0.18, min(w, h) / 2)
    let sw = max(w - 2*r, 0), sh = max(h - 2*r, 0)
    let arc = Double.pi * r / 2
    let totalLen = 2*sw + 2*sh + 4*arc
    var wo = 0.0, wn = 0.0
    for i in 0..<count {
        total += 1
        let d = CGFloat(i) / CGFloat(count) * totalLen
        guard let s = sample(d, inset: inset, w: w, h: h, r: r, sw: sw, sh: sh, arc: arc) else {
            nilCount += 1; continue
        }
        // 1. Is the point on the rounded-rect outline?
        let cx = clampv(s.point.x, inset + r, inset + w - r)
        let cy = clampv(s.point.y, inset + r, inset + h - r)
        let dist = ((s.point.x-cx)*(s.point.x-cx) + (s.point.y-cy)*(s.point.y-cy)).squareRoot()
        wo = max(wo, abs(dist - r))
        // 2. Is the normal unit length and pointing inward (toward that clamp point)?
        let nlen = (s.normal.dx*s.normal.dx + s.normal.dy*s.normal.dy).squareRoot()
        let ix = (cx - s.point.x)/r, iy = (cy - s.point.y)/r
        let dot = s.normal.dx*ix + s.normal.dy*iy
        wn = max(wn, max(abs(nlen - 1), abs(dot - 1)))
    }
    print(String(format: "  %-11@  r=%6.2f  outline err=%.2e  normal err=%.2e", name as NSString, r, wo, wn))
    worstOutline = max(worstOutline, wo); worstNormal = max(worstNormal, wn)
}
print("")
print(String(format: "ticks evaluated: %d   nil (gaps in outline): %d", total, nilCount))
print(String(format: "worst outline deviation: %.3e pt", worstOutline))
print(String(format: "worst normal error:      %.3e", worstNormal))
print((worstOutline < 1e-9 && worstNormal < 1e-9 && nilCount == 0) ? "GEOMETRY OK" : "GEOMETRY BROKEN")
