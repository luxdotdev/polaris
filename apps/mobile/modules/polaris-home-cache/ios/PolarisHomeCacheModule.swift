// The files behind apps/mobile/src/home/cache: each Host's last known rows, readable only while the
// iPhone is unlocked and never in a backup.
import ExpoModulesCore

private enum HomeCacheFolder {
  /// A larger file isn't one the app wrote (`MAX_RECORD_CHARS`, at most 4 bytes each).
  static let maxBytes = 800_000

  static func path() throws -> URL {
    try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    ).appendingPathComponent("home-cache", isDirectory: true)
  }

  /// Made on the first write; the backup exclusion covers everything in it.
  static func ready() throws -> URL {
    var folder = try path()
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    return folder
  }

  /// Names are `storeKey`s: letters, digits and dots, never a path.
  static func file(_ name: String, in folder: URL) throws -> URL {
    guard name.range(of: "^[A-Za-z0-9]+(\\.[A-Za-z0-9]+)*$", options: .regularExpression) != nil
    else {
      throw Exception(name: "HomeCacheName", description: "Not a home cache name")
    }
    return folder.appendingPathComponent(name, isDirectory: false)
  }
}

public class PolarisHomeCacheModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PolarisHomeCache")

    AsyncFunction("read") { (name: String) -> String? in
      let file = try HomeCacheFolder.file(name, in: HomeCacheFolder.path())
      guard FileManager.default.fileExists(atPath: file.path) else { return nil }
      let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      // An empty text reads as corrupt, so the app deletes the file.
      guard size <= HomeCacheFolder.maxBytes else { return "" }
      return String(data: try Data(contentsOf: file), encoding: .utf8) ?? ""
    }

    AsyncFunction("write") { (name: String, text: String) in
      let file = try HomeCacheFolder.file(name, in: HomeCacheFolder.ready())
      try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtection])
    }

    AsyncFunction("remove") { (name: String) in
      let file = try HomeCacheFolder.file(name, in: HomeCacheFolder.path())
      guard FileManager.default.fileExists(atPath: file.path) else { return }
      try FileManager.default.removeItem(at: file)
    }

    AsyncFunction("list") { () -> [String] in
      let folder = try HomeCacheFolder.path()
      guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
      return try FileManager.default.contentsOfDirectory(atPath: folder.path)
    }
  }
}
