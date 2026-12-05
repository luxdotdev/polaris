import type { MDXComponents } from "mdx/types";
import { Callout, Figure, Kbd, Step, Steps, Term, Terms, Ui } from "./components/docs/blocks";
import { ConstellationRun } from "./components/docs/diagrams/constellation-run";
import { HostMap } from "./components/docs/diagrams/host-map";
import {
  AttemptStates,
  ConnectionStates,
  SessionStates,
} from "./components/docs/diagrams/machines";
import {
  A,
  Code,
  H2,
  H3,
  Hr,
  Ol,
  P,
  Pre,
  Strong,
  Table,
  Td,
  Th,
  Ul,
} from "./components/docs/prose";

/** Every element and component the docs' MDX can use without an import. */
const components: MDXComponents = {
  h2: H2,
  h3: H3,
  p: P,
  a: A,
  ul: Ul,
  ol: Ol,
  code: Code,
  pre: Pre,
  table: Table,
  th: Th,
  td: Td,
  hr: Hr,
  strong: Strong,
  Callout,
  Figure,
  Kbd,
  Step,
  Steps,
  Term,
  Terms,
  Ui,
  ConstellationRun,
  HostMap,
  SessionStates,
  AttemptStates,
  ConnectionStates,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
