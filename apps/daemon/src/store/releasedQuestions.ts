import { OpenQuestion } from "@polaris/protocol";

/** The open questions once the Navigator lets go of the `held` ones: those wait on the user. */
export const releasedToUser = (
  questions: ReadonlyArray<OpenQuestion>,
  held: (q: OpenQuestion) => boolean
) =>
  questions.map((q) =>
    q.routedTo === "navigator" && held(q)
      ? new OpenQuestion({
          attemptId: q.attemptId,
          question: q.question,
          askedAt: q.askedAt,
          routedTo: "user",
        })
      : q
  );
