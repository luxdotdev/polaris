let answers = LiveAnswers()
let parent = LiveAnswerTarget(hostId: "studio", sessionId: "parent", requestId: "same")
let child = LiveAnswerTarget(hostId: "studio", sessionId: "child", requestId: "same")
let (submissions, queued) = AsyncStream<Void>.makeStream()
answers.onAnswer = { queued.yield() }

async let first: Void = answers.submit(parent, line: "git push main", decision: "approve")
async let second: Void = answers.submit(child, line: "git push staging", decision: "deny")
var submitted = submissions.makeAsyncIterator()
await submitted.next()
await submitted.next()
queued.finish()

precondition(Set(answers.take().compactMap { $0["sessionId"] }) == ["parent", "child"])
precondition(answers.done(parent) == 1, "finishing the parent must leave the child waiting")
precondition(answers.done(child) == 1, "the child must still have its own waiter")
_ = await (first, second)
