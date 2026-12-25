// The app's side of the widgets: apps/mobile/src/widgets/publish.ts writes the snapshot through
// this module into the App Group, then asks WidgetKit to redraw.
import ExpoModulesCore
import WidgetKit

public class PolarisWidgetsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PolarisWidgets")

    Function("write") { (suite: String, key: String, json: String) in
      UserDefaults(suiteName: suite)?.set(json, forKey: key)
    }

    Function("reload") {
      WidgetCenter.shared.reloadAllTimelines()
    }

    // Home's last known rows (apps/mobile/src/home/cache), kept in the app's own container.
    AsyncFunction("homeCacheRead") { (name: String) -> String? in
      try HomeCacheFolder.read(name)
    }

    AsyncFunction("homeCacheWrite") { (name: String, text: String) in
      try HomeCacheFolder.write(name, text)
    }

    AsyncFunction("homeCacheRemove") { (name: String) in
      try HomeCacheFolder.remove(name)
    }

    AsyncFunction("homeCacheList") { () -> [String] in
      try HomeCacheFolder.list()
    }
  }
}
