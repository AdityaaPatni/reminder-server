import SwiftUI

/// The tick scale that hugs the rounded screen edge. The perimeter is walked
/// analytically (four straight runs, four quarter arcs) so each tick can be
/// placed with a correct inward normal, including around the corners.
struct EdgeScale: View {
    let theme: Theme
    var count: Int = 124
    var corner: CGFloat = 0.18      // corner radius as a fraction of width
    var inset: CGFloat = 7

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width - inset * 2
            let h = geo.size.height - inset * 2
            let r = min(geo.size.width * corner, min(w, h) / 2)
            let straightW = max(w - 2*r, 0), straightH = max(h - 2*r, 0)
            let arc = CGFloat.pi * r / 2
            let total = 2*straightW + 2*straightH + 4*arc

            Canvas { ctx, _ in
                for i in 0..<count {
                    let d = CGFloat(i) / CGFloat(count) * total
                    guard let s = sample(d, inset: inset, w: w, h: h, r: r,
                                         sw: straightW, sh: straightH, arc: arc) else { continue }
                    let hot = i % 8 == 0
                    let len: CGFloat = hot ? 13 : 7
                    var p = Path()
                    p.move(to: s.point)
                    p.addLine(to: CGPoint(x: s.point.x + s.normal.dx * len,
                                          y: s.point.y + s.normal.dy * len))
                    ctx.stroke(p, with: .color(hot ? theme.tickHot : theme.tick),
                               lineWidth: hot ? 2.6 : 1.5)
                }
            }
        }
    }

    private struct Sample { let point: CGPoint; let normal: CGVector }

    /// Walks the outline clockwise from the start of the top edge.
    private func sample(_ d: CGFloat, inset: CGFloat, w: CGFloat, h: CGFloat, r: CGFloat,
                        sw: CGFloat, sh: CGFloat, arc: CGFloat) -> Sample? {
        let x0 = inset, y0 = inset
        var t = d
        if t < sw {   // top edge, inward normal points down
            return Sample(point: CGPoint(x: x0 + r + t, y: y0), normal: CGVector(dx: 0, dy: 1))
        }
        t -= sw
        if t < arc {  // top-right corner
            let a = -CGFloat.pi/2 + (t/arc) * (CGFloat.pi/2)
            return arcSample(center: CGPoint(x: x0 + w - r, y: y0 + r), r: r, a: a)
        }
        t -= arc
        if t < sh {   // right edge
            return Sample(point: CGPoint(x: x0 + w, y: y0 + r + t), normal: CGVector(dx: -1, dy: 0))
        }
        t -= sh
        if t < arc {  // bottom-right corner
            let a = (t/arc) * (CGFloat.pi/2)
            return arcSample(center: CGPoint(x: x0 + w - r, y: y0 + h - r), r: r, a: a)
        }
        t -= arc
        if t < sw {   // bottom edge
            return Sample(point: CGPoint(x: x0 + w - r - t, y: y0 + h), normal: CGVector(dx: 0, dy: -1))
        }
        t -= sw
        if t < arc {  // bottom-left corner
            let a = CGFloat.pi/2 + (t/arc) * (CGFloat.pi/2)
            return arcSample(center: CGPoint(x: x0 + r, y: y0 + h - r), r: r, a: a)
        }
        t -= arc
        if t < sh {   // left edge
            return Sample(point: CGPoint(x: x0, y: y0 + h - r - t), normal: CGVector(dx: 1, dy: 0))
        }
        t -= sh
        if t < arc {  // top-left corner
            let a = CGFloat.pi + (t/arc) * (CGFloat.pi/2)
            return arcSample(center: CGPoint(x: x0 + r, y: y0 + r), r: r, a: a)
        }
        return nil
    }

    private func arcSample(center: CGPoint, r: CGFloat, a: CGFloat) -> Sample {
        let pt = CGPoint(x: center.x + cos(a) * r, y: center.y + sin(a) * r)
        return Sample(point: pt, normal: CGVector(dx: -cos(a), dy: -sin(a)))
    }
}

/// Text that follows the screen edge, for the four corner labels.
struct CornerLabel: View {
    enum Spot { case topLeading, topTrailing, bottomLeading, bottomTrailing }
    let text: String
    let spot: Spot
    let color: Color
    var size: CGFloat = 13

    var body: some View {
        let angle: Angle
        switch spot {
        case .topLeading:     angle = .degrees(-7)
        case .topTrailing:    angle = .degrees(7)
        case .bottomLeading:  angle = .degrees(7)
        case .bottomTrailing: angle = .degrees(-7)
        }
        return Text(text)
            .font(.system(size: size, weight: .heavy))
            .tracking(size * 0.09)
            .foregroundStyle(color)
            .rotationEffect(angle)
    }
}
