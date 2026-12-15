// The app's three themes for its extensions (widgets, a Live Activity): Midnight, the default,
// Moonlit and Light. Values are @polaris/ui's tokens and the foot scene's hills; widgets.theme.test.ts checks.
import Foundation
import SwiftUI

/// The theme the app last wrote to the App Group (`src/widgets/theme.ts`): "midnight", "moonlit" or "light".
let themeKey = "polaris.theme"

/// A token as sRGB hex and an alpha, so the values read the same as in TypeScript.
struct ThemeColour: Equatable {
  let hex: UInt32
  let alpha: Double

  init(_ hex: UInt32, alpha: UInt32 = 0xFF) {
    self.hex = hex
    self.alpha = Double(alpha) / 255
  }

  var color: Color {
    Color(
      .sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255, opacity: alpha)
  }
}

struct ThemePalette: Equatable {
  let ground: ThemeColour
  let panel: ThemeColour
  let raised: ThemeColour
  let well: ThemeColour
  let hairline: ThemeColour
  let textStrong: ThemeColour
  let textDefault: ThemeColour
  let textSubtle: ThemeColour
  let textFaint: ThemeColour
  let starlight: ThemeColour
  let needsYou: ThemeColour
  let needsYouText: ThemeColour
  let failed: ThemeColour
  let failedText: ThemeColour
  let harnessClaudeCode: ThemeColour
  let harnessCodex: ThemeColour
  let harnessOpencode: ThemeColour
  let harnessAntigravity: ThemeColour
  let harnessCursor: ThemeColour
  let harnessFx: ThemeColour
  let harnessCopilot: ThemeColour
  let harnessMuse: ThemeColour
  /// The foot scene's sky along the hills, then its far and near hills (src/horizon/scene.ts).
  let hillSky: ThemeColour
  let hillFar: ThemeColour
  let hillNear: ThemeColour
}

enum PolarisTheme: String {
  case midnight
  case moonlit
  case light

  /// The app's choice, from the App Group's defaults; Midnight until the app has written one.
  static func current(_ defaults: UserDefaults?) -> PolarisTheme {
    defaults?.string(forKey: themeKey).flatMap(PolarisTheme.init(rawValue:)) ?? .midnight
  }

  var palette: ThemePalette {
    switch self {
    case .midnight: .midnight
    case .moonlit: .moonlit
    case .light: .light
    }
  }
}

extension ThemePalette {
  static let midnight = ThemePalette(
    ground: ThemeColour(0x000000),
    panel: ThemeColour(0x0A0B0D),
    raised: ThemeColour(0x141518),
    well: ThemeColour(0x0E0F12),
    hairline: ThemeColour(0xFFFFFF, alpha: 0x14),
    textStrong: ThemeColour(0xF4F5F7),
    textDefault: ThemeColour(0xE3E4E8),
    textSubtle: ThemeColour(0x9A9CA4),
    textFaint: ThemeColour(0x686A72),
    starlight: ThemeColour(0xBCD3FF),
    needsYou: ThemeColour(0xF2C84B),
    needsYouText: ThemeColour(0xF2C84B),
    failed: ThemeColour(0xF0645A),
    failedText: ThemeColour(0xF37B72),
    harnessClaudeCode: ThemeColour(0xD97757),
    harnessCodex: ThemeColour(0x6FCBA0),
    harnessOpencode: ThemeColour(0xE59AC1),
    harnessAntigravity: ThemeColour(0x1DCAF7),
    harnessCursor: ThemeColour(0xB394F5),
    harnessFx: ThemeColour(0xFFFFFF),
    harnessCopilot: ThemeColour(0xB8D94C),
    harnessMuse: ThemeColour(0x4C8DFF),
    hillSky: ThemeColour(0x040508),
    hillFar: ThemeColour(0x0A0B0F),
    hillNear: ThemeColour(0x040406)
  )

  static let moonlit = ThemePalette(
    ground: ThemeColour(0x151618),
    panel: ThemeColour(0x1A1B1D),
    raised: ThemeColour(0x26272B),
    well: ThemeColour(0x222327),
    hairline: ThemeColour(0xFFFFFF, alpha: 0x0F),
    textStrong: ThemeColour(0xF4F5F7),
    textDefault: ThemeColour(0xE3E4E8),
    textSubtle: ThemeColour(0x9A9CA4),
    textFaint: ThemeColour(0x686A72),
    starlight: ThemeColour(0xBCD3FF),
    needsYou: ThemeColour(0xF2C84B),
    needsYouText: ThemeColour(0xF2C84B),
    failed: ThemeColour(0xF0645A),
    failedText: ThemeColour(0xF37B72),
    harnessClaudeCode: ThemeColour(0xD97757),
    harnessCodex: ThemeColour(0x6FCBA0),
    harnessOpencode: ThemeColour(0xE59AC1),
    harnessAntigravity: ThemeColour(0x1DCAF7),
    harnessCursor: ThemeColour(0xB394F5),
    harnessFx: ThemeColour(0xFFFFFF),
    harnessCopilot: ThemeColour(0xB8D94C),
    harnessMuse: ThemeColour(0x4C8DFF),
    hillSky: ThemeColour(0x1C2542),
    hillFar: ThemeColour(0x141A2C),
    hillNear: ThemeColour(0x0B0F1E)
  )

  static let light = ThemePalette(
    ground: ThemeColour(0xF1F2F5),
    panel: ThemeColour(0xFFFFFF),
    raised: ThemeColour(0xFFFFFF),
    well: ThemeColour(0xF6F7F9),
    hairline: ThemeColour(0x000000, alpha: 0x12),
    textStrong: ThemeColour(0x17181A),
    textDefault: ThemeColour(0x333438),
    textSubtle: ThemeColour(0x66686F),
    textFaint: ThemeColour(0xA4A6AC),
    starlight: ThemeColour(0x4F82E8),
    needsYou: ThemeColour(0xB98A00),
    needsYouText: ThemeColour(0x856300),
    failed: ThemeColour(0xD23B30),
    failedText: ThemeColour(0xBF3228),
    harnessClaudeCode: ThemeColour(0xC4562F),
    harnessCodex: ThemeColour(0x1E8A5C),
    harnessOpencode: ThemeColour(0xB8466A),
    harnessAntigravity: ThemeColour(0x1880A0),
    harnessCursor: ThemeColour(0x6E47CC),
    harnessFx: ThemeColour(0x000000),
    harnessCopilot: ThemeColour(0x5E7A12),
    harnessMuse: ThemeColour(0x0866FF),
    hillSky: ThemeColour(0xFFFAEC),
    hillFar: ThemeColour(0xF1FCE8),
    hillNear: ThemeColour(0xE4FADD)
  )
}
