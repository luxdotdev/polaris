// The window metrics apps/mobile/src/duo lays the iPhone Duo out from (ADR 0146): a full-screen
// view that reports its size, size class, safe area and reserved regions.
import ExpoModulesCore

public class PolarisHingeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PolarisHinge")

    View(PolarisLayoutMetricsView.self) {
      ViewName("LayoutMetrics")
      Events("onMetricsChange")
    }
  }
}
