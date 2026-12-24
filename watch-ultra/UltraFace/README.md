# UltraFace — a Modular Ultra style face for Apple Watch

A watchOS app that renders a Modular Ultra style display: edge tick scale,
corner labels, large digital time, a wide metric tile and three round
complication wells.

## What this is, and what it is not

watchOS has **no third-party watch face API**. There is no face target in
Xcode and never has been. Every "Ultra face" app on the App Store is a
full-screen app pretending to be a face, and so is this one.

That means:

- It appears when you open it, not on wrist raise, until you change the two
  settings below.
- In Always-On it gets a dimmed snapshot refreshed roughly once a minute. The
  face is built to degrade gracefully into that, but it is not the 1 Hz the
  real face gets.
- You cannot swipe to it with the Digital Crown alongside real faces.
- It cannot host other apps' complications.
- It uses more battery than a native face.

## Data: what is real, and what is missing

Everything displayed is read from the device. Nothing is simulated. Where a
reading is unavailable or permission is refused, the face shows `--` rather
than a placeholder number.

| Element | Source | Real? |
|---|---|---|
| Time, date | System clock | Yes |
| Heart rate | HealthKit `heartRate` | Yes |
| Move tile | HealthKit `activeEnergyBurned` + activity summary goal | Yes |
| Exercise minutes | HealthKit `appleExerciseTime` | Yes |
| Battery | `WKInterfaceDevice.batteryLevel` | Yes |

**Readiness, Training Load and Vitals status are deliberately absent.** Apple
computes those and exposes no public API for them, so they cannot be read by a
third-party app. The large tile shows Move ring progress instead. The `VITALS`,
`TRAINING`, `TYPICAL` and `STEADY` corner words are static labels, matching the
reference layout — they are not live classifications.

## Build (free Apple ID)

1. Xcode → File → New → Project → **watchOS → App**.
   - Product Name: `UltraFace`
   - Interface: SwiftUI, Language: Swift
   - Uncheck Include Notification Scene / Complication.
2. Delete the generated `ContentView.swift` and `*App.swift`.
3. Drag every file from `Sources/` into the watch app target.
4. Merge the keys from `Info.plist` here into the target's Info settings
   (Target → Info). `NSHealthShareUsageDescription` is **required** — without
   it the app crashes the moment it asks for Health access.
5. Target → Signing & Capabilities:
   - Team: your personal Apple ID.
   - Click **+ Capability** → **HealthKit**.
6. Select your watch as the run destination and press Run.

With a free Apple ID the provisioning profile expires after **7 days**; rebuild
from Xcode to reinstall. A paid account ($99/yr) removes that.

## Make it behave like a face

Both settings are on the watch:

- **Settings → General → Return to Clock → UltraFace → Return to App.**
  The app stays on screen instead of dropping back to the real clock.
- **Settings → Display & Brightness → Always On → App Settings → UltraFace →
  On.** Keeps it visible, dimmed, with the wrist down.

## Interaction

- **Tap anywhere** — toggles Night Mode (everything red, to protect night
  vision). The choice persists across launches.

## Layout provenance

Ring and element positions were measured from a reference render of the real
face and are stored as fractions of the screen, so the layout scales to any
watch size rather than being hard-coded to 49mm.

`../modular-mock.js` regenerates the design mock these proportions came from;
it renders in a browser, which is how the layout was iterated without a Mac.
