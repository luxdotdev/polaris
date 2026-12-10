import Foundation

struct LiveAnswerTarget: Hashable, Sendable {
  let hostId: String
  let sessionId: String
  let requestId: String
}

/// Answers from the intent waiting for JS: JS takes them (`takeAnswers`) and reports each sent.
final class LiveAnswers: @unchecked Sendable {
  static let shared = LiveAnswers()
  /// Within an intent's ~30 s, as ANSWER_WAIT_MS in src/push/deliver.ts.
  static let waitSeconds: UInt64 = 25

  private let lock = NSLock()
  private var unclaimed: [[String: String]] = []
  private var waiting: [LiveAnswerTarget: [CheckedContinuation<Void, Never>]] = [:]
  /// Set by the module while JS listens: nudges it to take the new answer.
  var onAnswer: (() -> Void)?

  func submit(_ target: LiveAnswerTarget, line: String, decision: String) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      lock.lock()
      unclaimed.append([
        "hostId": target.hostId, "sessionId": target.sessionId, "requestId": target.requestId,
        "line": line, "decision": decision,
      ])
      waiting[target, default: []].append(continuation)
      let nudge = onAnswer
      lock.unlock()
      nudge?()
      Task {
        try? await Task.sleep(nanoseconds: Self.waitSeconds * 1_000_000_000)
        self.done(target)
      }
    }
  }

  func take() -> [[String: String]] {
    lock.lock()
    defer { lock.unlock() }
    let taken = unclaimed
    unclaimed = []
    return taken
  }

  /// Sent, or given up on: the matching intents return either way.
  @discardableResult
  func done(_ target: LiveAnswerTarget) -> Int {
    lock.lock()
    let resumed = waiting.removeValue(forKey: target) ?? []
    lock.unlock()
    resumed.forEach { $0.resume() }
    return resumed.count
  }
}
