// Portions adapted from pingdotgg/t3code@9422b58c8e340a8db3316451be6dd67af7e23b96 (MIT)
// apps/mobile/modules/t3-native-controls/ios/T3LayoutMetricsView.swift
import ExpoModulesCore
import UIKit

/// Reports the window's geometry in this full-screen view's coordinates, with the reservations a
/// safe area cannot describe, such as the Duo's fold. Layout reads these, never the hinge's state.
final class PolarisLayoutMetricsView: ExpoView {
  let onMetricsChange = EventDispatcher()
  private var lastMetrics: NSDictionary?
  /// Nil until known: a device with a hinge says so in its first hinge update.
  private var hasHinge: Bool? = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    if #available(iOS 17.0, *) {
      registerForTraitChanges([UITraitHorizontalSizeClass.self, UITraitVerticalSizeClass.self]) {
        (view: PolarisLayoutMetricsView, _: UITraitCollection) in
        view.publishMetrics()
      }
    }
    // The hinge and vertical-bar APIs ship in the iOS 27.1 SDK, whose UIKit is 9127.0.85.
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      hasHinge = nil
      addInteraction(UIHingeInteraction { [weak self] _, update in
        guard let self, self.window != nil else { return }
        // The capability is sticky: it survives detaching and never follows the angle.
        let hasHinge = self.hasHinge == true || update.hinge != nil
        guard self.hasHinge != hasHinge else { return }
        self.hasHinge = hasHinge
        self.publishMetrics()
      })
      registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
        (view: PolarisLayoutMetricsView, _: UITraitCollection) in
        view.publishMetrics()
      }
    }
    #endif
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    lastMetrics = nil
    assumeNoHingeIfSilent()
    publishMetrics()
  }

  /// UIKit sends hinge updates only on devices with a hinge, so silence for 0.25 s means none.
  private func assumeNoHingeIfSilent() {
    guard window != nil, hasHinge == nil else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
      guard let self, self.window != nil, self.hasHinge == nil else { return }
      self.hasHinge = false
      self.publishMetrics()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    publishMetrics()
  }

  /// Before iOS 17 there is no trait registration; the size classes arrive here.
  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if #unavailable(iOS 17.0) { publishMetrics() }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    publishMetrics()
  }

  /// Publishes before the hinge is known too (without `hasHinge`): panes never wait on it.
  private func publishMetrics() {
    guard window != nil, bounds.width > 0, bounds.height > 0 else { return }
    var verticalBarEdge = "none"
    var regions: [[String: Any]] = []
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
      switch traitCollection.verticalBarEdge {
      case .leading: verticalBarEdge = rtl ? "right" : "left"
      case .trailing: verticalBarEdge = rtl ? "left" : "right"
      default: break
      }
      for kind in [UIView.ReservedRegion.Kind.division, .occlusion] {
        for region in reservedRegions(kind: kind) where region.isActive {
          let frame = region.frame.intersection(bounds)
          guard !frame.isNull, !frame.isEmpty else { continue }
          regions.append([
            "kind": kind == .division ? "division" : "occlusion",
            "x": frame.minX, "y": frame.minY,
            "width": frame.width, "height": frame.height,
          ])
        }
      }
    }
    #endif
    var metrics: [String: Any] = [
      "width": bounds.width, "height": bounds.height,
      "horizontalSizeClass": traitCollection.horizontalSizeClass == .regular ? "regular" : "compact",
      "verticalBarEdge": verticalBarEdge,
      "safeArea": [
        "top": safeAreaInsets.top, "bottom": safeAreaInsets.bottom,
        "left": safeAreaInsets.left, "right": safeAreaInsets.right,
      ],
      "reservedRegions": regions,
    ]
    metrics["hasHinge"] = hasHinge
    let next = metrics as NSDictionary
    guard lastMetrics?.isEqual(next) != true else { return }
    lastMetrics = next
    onMetricsChange(metrics)
  }
}
