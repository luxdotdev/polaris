// Approve, Always here and Deny on the Live Activity's takeover. The same type as
// targets/widgets/LiveIntents.swift; iOS runs this copy, in the app, and JS sends the answer.
import AppIntents
import Foundation

enum LiveDecision: String, AppEnum {
  case approve
  case always
  case deny

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Answer"
  static let caseDisplayRepresentations: [LiveDecision: DisplayRepresentation] = [
    .approve: "Approve", .always: "Always here", .deny: "Deny",
  ]
}

struct LiveAnswerIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Answer an agent session"
  static let isDiscoverable = false
  /// As the notification's actions: Face ID or the passcode first.
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Host") var hostId: String
  @Parameter(title: "Session") var sessionId: String
  @Parameter(title: "Request") var requestId: String
  /// The request's line as the takeover showed it: the app answers only if the Host says the same.
  @Parameter(title: "Line") var line: String
  @Parameter(title: "Answer") var decision: LiveDecision

  init() {}

  init(hostId: String, sessionId: String, requestId: String, line: String, decision: LiveDecision) {
    self.hostId = hostId
    self.sessionId = sessionId
    self.requestId = requestId
    self.line = line
    self.decision = decision
  }

  /// Hands the answer to JS and waits, within the intent's background time, until it was sent.
  func perform() async throws -> some IntentResult {
    let target = LiveAnswerTarget(hostId: hostId, sessionId: sessionId, requestId: requestId)
    await LiveAnswers.shared.submit(target, line: line, decision: decision.rawValue)
    return .result()
  }
}
