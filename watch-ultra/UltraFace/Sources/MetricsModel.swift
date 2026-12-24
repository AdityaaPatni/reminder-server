import Foundation
import Combine
import HealthKit
#if os(watchOS)
import WatchKit
#endif

/// Real device and Health readings only.
///
/// Every value is optional and stays `nil` when the metric is unavailable or
/// permission was refused, so the face renders "--" rather than inventing a
/// plausible number.
///
/// Note on what is deliberately absent: Readiness and Training Load are
/// computed by Apple and exposed through no public API, so this model does not
/// attempt them. The large tile shows Move ring progress, which is real.
@MainActor
final class MetricsModel: ObservableObject {
    @Published var heartRate: Int?
    @Published var activeEnergy: Double?        // kcal burned today
    @Published var moveGoal: Double?            // kcal goal for today
    @Published var exerciseMinutes: Int?
    @Published var batteryPercent: Int?
    @Published var healthAuthorised = false

    private let store = HKHealthStore()
    private var hrQuery: HKQuery?
    private var timer: Timer?

    private var readTypes: Set<HKObjectType> {
        var s = Set<HKObjectType>()
        if let hr = HKObjectType.quantityType(forIdentifier: .heartRate) { s.insert(hr) }
        if let ae = HKObjectType.quantityType(forIdentifier: .activeEnergyBurned) { s.insert(ae) }
        if let ex = HKObjectType.quantityType(forIdentifier: .appleExerciseTime) { s.insert(ex) }
        s.insert(HKObjectType.activitySummaryType() as HKObjectType)
        return s
    }

    func start() {
        #if os(watchOS)
        WKInterfaceDevice.current().isBatteryMonitoringEnabled = true
        #endif
        readBattery()

        guard HKHealthStore.isHealthDataAvailable() else { return }
        store.requestAuthorization(toShare: nil, read: readTypes) { [weak self] ok, _ in
            Task { @MainActor in
                self?.healthAuthorised = ok
                guard ok else { return }
                self?.observeHeartRate()
                self?.refreshTotals()
            }
        }

        timer?.invalidate()
        let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.readBattery()
                self?.refreshTotals()
            }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func stop() {
        timer?.invalidate(); timer = nil
        if let q = hrQuery { store.stop(q); hrQuery = nil }
    }

    private func readBattery() {
        #if os(watchOS)
        let lvl = WKInterfaceDevice.current().batteryLevel
        batteryPercent = lvl < 0 ? nil : Int((lvl * 100).rounded())
        #endif
    }

    private func observeHeartRate() {
        guard let type = HKObjectType.quantityType(forIdentifier: .heartRate) else { return }
        let unit = HKUnit.count().unitDivided(by: .minute())
        // @Sendable: HealthKit delivers these off the main actor.
        let handler: @Sendable (HKAnchoredObjectQuery, [HKSample]?, [HKDeletedObject]?, HKQueryAnchor?, Error?) -> Void = {
            [weak self] _, samples, _, _, _ in
            guard let s = (samples as? [HKQuantitySample])?.last else { return }
            let bpm = Int(s.quantity.doubleValue(for: unit).rounded())
            Task { @MainActor in self?.heartRate = bpm }
        }
        let q = HKAnchoredObjectQuery(type: type, predicate: nil, anchor: nil,
                                      limit: HKObjectQueryNoLimit, resultsHandler: handler)
        q.updateHandler = handler
        hrQuery = q
        store.execute(q)
    }

    private func refreshTotals() {
        let cal = Calendar.current
        let start = cal.startOfDay(for: Date())
        let pred = HKQuery.predicateForSamples(withStart: start, end: Date())

        if let ae = HKObjectType.quantityType(forIdentifier: .activeEnergyBurned) {
            let q = HKStatisticsQuery(quantityType: ae, quantitySamplePredicate: pred,
                                      options: .cumulativeSum) { [weak self] _, stats, _ in
                let kcal = stats?.sumQuantity()?.doubleValue(for: .kilocalorie())
                Task { @MainActor in self?.activeEnergy = kcal }
            }
            store.execute(q)
        }

        if let ex = HKObjectType.quantityType(forIdentifier: .appleExerciseTime) {
            let q = HKStatisticsQuery(quantityType: ex, quantitySamplePredicate: pred,
                                      options: .cumulativeSum) { [weak self] _, stats, _ in
                let mins = stats?.sumQuantity()?.doubleValue(for: .minute())
                Task { @MainActor in self?.exerciseMinutes = mins.map { Int($0.rounded()) } }
            }
            store.execute(q)
        }

        // The Move goal comes from the day's activity summary.
        var comps = cal.dateComponents([.year, .month, .day], from: Date())
        comps.calendar = cal
        let sPred = HKQuery.predicateForActivitySummary(with: comps)
        let sq = HKActivitySummaryQuery(predicate: sPred) { [weak self] _, summaries, _ in
            let goal = summaries?.first?.activeEnergyBurnedGoal.doubleValue(for: .kilocalorie())
            Task { @MainActor in self?.moveGoal = (goal ?? 0) > 0 ? goal : nil }
        }
        store.execute(sq)
    }
}
