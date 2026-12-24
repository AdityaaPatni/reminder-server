import SwiftUI

struct ModularFaceView: View {
    /// Fixed anchor for the tick schedule; see the TimelineView below.
    private static let epoch = Date(timeIntervalSince1970: 0)

    @StateObject private var metrics = MetricsModel()
    @AppStorage("nightMode") private var nightMode = false
    @Environment(\.isLuminanceReduced) private var lowLuminance
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width, h = geo.size.height
            let base = (nightMode ? Theme.night : Theme.day)
            let t = lowLuminance ? base.dimmed : base

            // Always-On refreshes about once a minute, so there is no point
            // driving this faster than the minute hand of the clock.
            // The schedule's start date must be stable. Using `.now` here
            // rebuilds the schedule on every body evaluation, which can spin.
            TimelineView(.periodic(from: Self.epoch, by: lowLuminance ? 60 : 1)) { ctx in
                ZStack {
                    Color.black.ignoresSafeArea()
                    EdgeScale(theme: t)

                    let lbl = w * 0.031
                    CornerLabel(text: "VITALS", spot: .topLeading, color: t.sub, size: lbl)
                        .position(x: w * 0.270, y: h * 0.098)
                    CornerLabel(text: "TRAINING", spot: .topTrailing, color: t.sub, size: lbl)
                        .position(x: w * 0.730, y: h * 0.098)
                    CornerLabel(text: "TYPICAL", spot: .bottomLeading, color: t.accent, size: lbl)
                        .position(x: w * 0.270, y: h * 0.903)
                    CornerLabel(text: "STEADY", spot: .bottomTrailing, color: t.accent, size: lbl)
                        .position(x: w * 0.730, y: h * 0.903)

                    Text(dateLine(ctx.date))
                        .font(.system(size: w * 0.054, weight: .heavy))
                        .foregroundStyle(t.ink)
                        .position(x: w * 0.5, y: h * 0.161)

                    Text(timeLine(ctx.date))
                        .font(.system(size: w * 0.224, weight: .heavy, design: .rounded))
                        .scaleEffect(x: 0.76, y: 1.0)
                        .foregroundStyle(t.ink)
                        .position(x: w * 0.5, y: h * 0.295)

                    moveTile(w: w, h: h, theme: t)
                    bottomRow(w: w, h: h, theme: t)
                }
            }
            .contentShape(Rectangle())
            .onTapGesture { nightMode.toggle() }
        }
        .ignoresSafeArea()
        .onAppear { metrics.start() }
        .onDisappear { metrics.stop() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { metrics.start() } else { metrics.stop() }
        }
    }

    // MARK: - Pieces

    /// Stands in for Apple's Readiness tile. Readiness has no public API, so
    /// this shows Move ring progress, which is a real reading.
    private func moveTile(w: CGFloat, h: CGFloat, theme t: Theme) -> some View {
        let kcal = metrics.activeEnergy
        let goal = metrics.moveGoal
        let frac: Double = {
            guard let k = kcal, let g = goal, g > 0 else { return 0 }
            return min(k / g, 1.0)
        }()
        return ZStack {
            RoundedRectangle(cornerRadius: w * 0.059, style: .continuous)
                .fill(t.tile)
            HStack(spacing: w * 0.045) {
                ZStack {
                    Circle().trim(from: 0, to: 0.5)
                        .stroke(Color(white: 0.23), style: .init(lineWidth: w * 0.027, lineCap: .round))
                        .rotationEffect(.degrees(180))
                    Circle().trim(from: 0, to: 0.5 * frac)
                        .stroke(t.good, style: .init(lineWidth: w * 0.027, lineCap: .round))
                        .rotationEffect(.degrees(180))
                    Text(kcal.map { "\(Int($0))" } ?? "--")
                        .font(.system(size: w * 0.068, weight: .heavy, design: .rounded))
                        .foregroundStyle(t.ink)
                        .offset(y: w * 0.022)
                }
                .frame(width: w * 0.185, height: w * 0.185)

                VStack(alignment: .leading, spacing: w * 0.012) {
                    Text("Move")
                        .font(.system(size: w * 0.051, weight: .bold))
                        .foregroundStyle(t.ink)
                    Text(goal.map { "of \(Int($0)) KCAL" } ?? "NO GOAL DATA")
                        .font(.system(size: w * 0.046, weight: .bold))
                        .foregroundStyle(t.good)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, w * 0.055)
        }
        .frame(width: w * 0.786, height: h * 0.207)
        .position(x: w * 0.5, y: h * 0.498)
    }

    private func bottomRow(w: CGFloat, h: CGFloat, theme t: Theme) -> some View {
        let d = w * 0.22
        return ZStack {
            well(d: d, theme: t) {
                VStack(spacing: 0) {
                    Image(systemName: "heart.fill")
                        .font(.system(size: w * 0.055))
                        .foregroundStyle(t.heart)
                    Text(metrics.heartRate.map { "\($0)" } ?? "--")
                        .font(.system(size: w * 0.073, weight: .heavy, design: .rounded))
                        .foregroundStyle(t.ink)
                    Text("BPM")
                        .font(.system(size: w * 0.032, weight: .heavy))
                        .foregroundStyle(t.heart)
                }
            }
            .position(x: w * 0.259, y: h * 0.793)

            well(d: d, theme: t) {
                VStack(spacing: 0) {
                    Image(systemName: "figure.run")
                        .font(.system(size: w * 0.075))
                        .foregroundStyle(Color(red: 0.19, green: 0.82, blue: 0.35))
                    Text(metrics.exerciseMinutes.map { "\($0)" } ?? "--")
                        .font(.system(size: w * 0.063, weight: .heavy, design: .rounded))
                        .foregroundStyle(t.ink)
                }
            }
            .position(x: w * 0.5, y: h * 0.793)

            well(d: d, theme: t) {
                VStack(spacing: 0) {
                    Image(systemName: "bolt.fill")
                        .font(.system(size: w * 0.050))
                        .foregroundStyle(Color(red: 1.0, green: 0.84, blue: 0.04))
                    Text(metrics.batteryPercent.map { "\($0)" } ?? "--")
                        .font(.system(size: w * 0.073, weight: .heavy, design: .rounded))
                        .foregroundStyle(t.ink)
                    Text("%")
                        .font(.system(size: w * 0.032, weight: .heavy))
                        .foregroundStyle(t.sub)
                }
            }
            .position(x: w * 0.741, y: h * 0.793)
        }
    }

    private func well<C: View>(d: CGFloat, theme t: Theme, @ViewBuilder content: () -> C) -> some View {
        ZStack { Circle().fill(t.tile); content() }.frame(width: d, height: d)
    }

    // MARK: - Formatting

    private func dateLine(_ d: Date) -> String {
        let f = DateFormatter(); f.dateFormat = "EEE MMM d"
        return f.string(from: d).uppercased()
    }

    private func timeLine(_ d: Date) -> String {
        let f = DateFormatter()
        // Honour the device's 12/24-hour setting, but drop the AM/PM suffix:
        // the real face shows bare digits.
        let probe = DateFormatter.dateFormat(fromTemplate: "j", options: 0,
                                             locale: .current) ?? "H"
        f.dateFormat = probe.contains("a") ? "h:mm" : "HH:mm"
        return f.string(from: d)
    }
}
