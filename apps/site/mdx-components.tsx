import type { MDXComponents } from "mdx/types";
import { Callout, Figure, Kbd, Step, Steps, Term, Terms, Ui } from "./components/docs/blocks";
import { ConstellationRun } from "./components/docs/diagrams/constellation-run";
import { HostMap } from "./components/docs/diagrams/host-map";
import { DataAgentAccess } from "./components/docs/diagrams/data-access";
import { DataView } from "./components/docs/diagrams/data-view";
import { RequestsView } from "./components/docs/diagrams/requests-view";
import { TracesView } from "./components/docs/diagrams/traces-view";
import { EditPredictions } from "./components/docs/diagrams/edit-predictions";
import { HostAddresses } from "./components/docs/diagrams/host-addresses";
import { InlineBlame } from "./components/docs/diagrams/inline-blame";
import { WhoSharesWhat } from "./components/docs/diagrams/who-shares-what";
import { FirstRun } from "./components/docs/diagrams/first-run";
import { FirstSessionFlow } from "./components/docs/diagrams/first-session-flow";
import { OrchestrateMap } from "./components/docs/diagrams/orchestrate-map";
import { SettingsMap } from "./components/docs/diagrams/settings-map";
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
  DataView,
  DataAgentAccess,
  TracesView,
  RequestsView,
  EditPredictions,
  HostAddresses,
  InlineBlame,
  WhoSharesWhat,
  FirstRun,
  FirstSessionFlow,
  OrchestrateMap,
  SettingsMap,
  SessionStates,
  AttemptStates,
  ConnectionStates,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
