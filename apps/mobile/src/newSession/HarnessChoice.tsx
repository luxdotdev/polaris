/**
 * Under a new session's composer: the Harness cards, the chosen one's setup when it can't start
 * yet (the Desktop App's `SetupNote`), or, with none ready, each Harness's reason (MX-AR).
 */
import { mobileType } from "@polaris/ui/tokens";
import { Text, View } from "react-native";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import type { NewSessionApi } from "./api.ts";
import { cardOptions } from "./cards.ts";
import { HarnessCards } from "./HarnessCards.tsx";
import { lastUsedHarnesses } from "./model.ts";
import { NotReadyPanel } from "./NotReadyPanel.tsx";
import { useCardModels } from "./useCardModels.ts";
import type { NewSession } from "./useNewSession.ts";

const SetupNote = ({ session }: { readonly session: NewSession }) => {
  const styles = useStyles();
  const { load, harness } = session.choice;

  if (load.kind !== "loaded") return null;
  const option = load.options.find((o) => o.kind === harness);
  const why = load.notReady.find((h) => h.kind === harness);

  if (option === undefined || option.startable) return null;

  return (
    <View style={styles.setup} testID="harness-setup">
      <Text style={styles.setupLine} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {option.name} can't start yet.
      </Text>
      {why === undefined ? null : (
        <Text style={styles.setupDetail} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {why.remedy}
        </Text>
      )}
    </View>
  );
};

export const HarnessChoice = ({
  session,
  columns,
  api,
}: {
  readonly session: NewSession;
  readonly columns: 1 | 2;
  readonly api: NewSessionApi;
}) => {
  const { host, choice } = session;
  const options = choice.load.kind === "loaded" ? choice.load.options : [];
  const cards = host === null ? [] : cardOptions(options, lastUsedHarnesses(host), choice.harness);

  const models = useCardModels(
    api,
    host?.hostId ?? null,
    cards.filter((o) => o.startable).map((o) => o.kind)
  );

  if (host !== null && choice.load.kind === "loaded" && choice.harness === null)
    return (
      <NotReadyPanel
        hostName={host.hostName}
        harnesses={choice.load.notReady}
        onCheckAgain={choice.refresh}
      />
    );

  if (cards.length === 0) return null;

  return (
    <>
      <HarnessCards
        options={cards}
        chosen={choice.harness}
        columns={columns}
        models={(kind) =>
          kind === choice.harness && choice.models.length > 0 ? choice.models : models(kind)
        }
        picked={choice.model}
        onChoose={choice.setHarness}
      />
      <SetupNote session={session} />
    </>
  );
};

const useStyles = themedStyles((colours) => ({
  setup: {
    gap: 4,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  setupLine: { ...mobileType.callout, color: colours.textDefault },
  setupDetail: { ...mobileType.footnote, color: colours.textSubtle },
}));
