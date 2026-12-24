import SwiftUI

/// Palette for the two display modes. Night Mode renders everything red to
/// preserve night vision, matching how Apple describes the behaviour.
struct Theme {
    let ink: Color
    let sub: Color
    let accent: Color
    let tile: Color
    let tick: Color
    let tickHot: Color
    let good: Color
    let heart: Color

    static let day = Theme(
        ink: .white,
        sub: Color(red: 0.54, green: 0.54, blue: 0.54),
        accent: Color(red: 0.35, green: 0.78, blue: 0.98),
        tile: Color(red: 0.11, green: 0.11, blue: 0.12),
        tick: Color(red: 0.54, green: 0.54, blue: 0.54),
        tickHot: .white,
        good: Color(red: 0.25, green: 0.87, blue: 0.78),
        heart: Color(red: 1.00, green: 0.22, blue: 0.37)
    )

    static let night = Theme(
        ink: Color(red: 1.0, green: 0.23, blue: 0.19),
        sub: Color(red: 0.56, green: 0.15, blue: 0.15),
        accent: Color(red: 1.0, green: 0.23, blue: 0.19),
        tile: Color(red: 0.10, green: 0.03, blue: 0.03),
        tick: Color(red: 0.48, green: 0.12, blue: 0.12),
        tickHot: Color(red: 1.0, green: 0.23, blue: 0.19),
        good: Color(red: 1.0, green: 0.23, blue: 0.19),
        heart: Color(red: 1.0, green: 0.23, blue: 0.19)
    )

    /// Always-On Display wants a dimmer frame.
    var dimmed: Theme {
        Theme(ink: ink.opacity(0.62), sub: sub.opacity(0.45), accent: accent.opacity(0.55),
              tile: tile.opacity(0.75), tick: tick.opacity(0.4), tickHot: tickHot.opacity(0.5),
              good: good.opacity(0.55), heart: heart.opacity(0.55))
    }
}
