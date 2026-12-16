/**
 * The model sheet the composer's chip opens (DESIGN.md, Mobile chrome redesign: Composer): the
 * session's Harness, its Model and effort, and the permission mode, on an instrument sheet.
 */
import type { Model } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useEffect } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View } from "react-native";
import { FormSheet, SheetHeader, SheetKicker, Well } from "../sheet";
import { useTheme } from "../theme";
import { harnessName } from "../thread/labels.ts";
import {
  DaybreakChoice,
  effortFor,
  ModelSection,
  modelSectionOf,
  picks,
  tapPicks,
} from "./modelSheet.ts";
import type { ModelSheetInput } from "./useModelSheet.ts";

const Section = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <>
    <SheetKicker parts={[title]} />
    <Well style={styles.well}>{children}</Well>
  </>
);

export const SheetOption = ({
  title,
  detail,
  on,
  disabled = false,
  onPress,
}: {
  readonly title: string;
  readonly detail: string | null;
  readonly on: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) => {
  const { colours } = useTheme();

  return (
    <Pressable
      style={[styles.row, disabled ? styles.dim : null]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: on, disabled }}
    >
      <View style={styles.rowText}>
        <Text style={[styles.title, { color: colours.textStrong }]}>{title}</Text>
        {detail === null ? null : (
          <Text style={[styles.detail, { color: colours.textSubtle }]} numberOfLines={2}>
            {detail}
          </Text>
        )}
      </View>
      <Text style={[styles.check, { color: colours.starlightText }, on ? null : styles.hidden]}>
        ✓
      </Text>
    </Pressable>
  );
};

const Efforts = ({ input, model }: { readonly input: ModelSheetInput; readonly model: Model }) => {
  const { colours } = useTheme();
  const current = input.harnessPick === "choose" ? input.effort : effortFor(model, input.effort);
  const locked = !picks(input.change);

  return (
    <View style={styles.efforts}>
      {model.efforts.map((effort) => {
        const on = effort === current;

        return (
          <Pressable
            key={effort}
            disabled={locked || on}
            onPress={() => input.pickModel(model, effort)}
            accessibilityRole="button"
            accessibilityState={{ selected: on, disabled: locked }}
            style={[
              styles.effort,
              { borderColor: colours.hairline },
              on ? { backgroundColor: colours.fillSelected } : null,
              locked && !on ? styles.dim : null,
            ]}
          >
            <Text
              style={[styles.effortLabel, { color: on ? colours.textStrong : colours.textDefault }]}
            >
              {effort}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
};

const Note = ({
  children,
  failed = false,
}: {
  readonly children: string;
  readonly failed?: boolean;
}) => {
  const { colours } = useTheme();

  return (
    <Text style={[styles.note, { color: failed ? colours.failedText : colours.textSubtle }]}>
      {children}
    </Text>
  );
};

/** The Model section from one view: its Models and line, that it lists none, or that it's checking. */
const modelsOf = (input: ModelSheetInput) =>
  ModelSection.$match(modelSectionOf(input), {
    Models: ({ models, locked, line }) => (
      <>
        {models.map((model) => (
          <SheetOption
            key={model.id}
            title={model.name}
            detail={model.description}
            on={model.id === input.model?.id}
            disabled={locked}
            onPress={() => {
              if (tapPicks(input, model)) input.pickModel(model, input.effort);
            }}
          />
        ))}
        {line === null ? null : <Note>{line}</Note>}
      </>
    ),
    Unlisted: ({ line }) => <Note>{line}</Note>,
    Unchecked: ({ line }) => <Note>{line}</Note>,
  });

/** Daybreak for the session (ADR 0147): on a Model that takes it, else off with why. */
const daybreakOf = (input: ModelSheetInput) =>
  DaybreakChoice.$match(input.daybreak, {
    Hidden: () => null,
    Offered: ({ on }) => (
      <Section title="Daybreak">
        <SheetOption
          title="Daybreak"
          detail="Security access for this session"
          on={on}
          disabled={!picks(input.change)}
          onPress={() => input.setDaybreak(!on)}
        />
      </Section>
    ),
    Refused: ({ reason }) => (
      <Section title="Daybreak">
        <SheetOption
          title="Daybreak"
          detail={reason}
          on={false}
          disabled
          onPress={() => undefined}
        />
      </Section>
    ),
  });

export const ModelSheet = ({ input }: { readonly input: ModelSheetInput }) => {
  const close = () => input.setOpen(false);

  // Nothing here is typed: the composer's keyboard goes down rather than hide the choices.
  useEffect(() => {
    if (input.open) Keyboard.dismiss();
  }, [input.open]);

  return (
    <FormSheet open={input.open} onClose={close} detents={["medium", "large"]}>
      <SheetHeader title={input.label} onClose={close} />
      <Section title="Harness">
        <SheetOption
          title={harnessName(input.harness)}
          detail={null}
          on
          onPress={() => undefined}
        />
        {input.forkTo.map((option) => (
          <SheetOption
            key={option.kind}
            title={option.name}
            detail={input.harnessPick === "fork" ? `Fork on ${option.name}` : null}
            on={false}
            onPress={() => input.forkOn(option.kind)}
          />
        ))}
      </Section>
      <Section title="Model">
        {modelsOf(input)}
        {input.error === null ? null : <Note failed>{input.error}</Note>}
      </Section>
      {input.model === null || input.model.efforts.length === 0 ? null : (
        <Section title="Effort">
          <Efforts input={input} model={input.model} />
        </Section>
      )}
      {daybreakOf(input)}
      {/* A new session's permission mode has its own chip (MR-4a), so its sheet leaves it out. */}
      {input.permissions.length === 0 ? null : (
        <Section title="Permissions">
          {input.permissions.map((option) => (
            <SheetOption
              key={option.mode}
              title={option.label}
              detail={option.detail}
              on={option.mode === input.permission}
              onPress={() => input.pickPermission(option.mode)}
            />
          ))}
        </Section>
      )}
    </FormSheet>
  );
};

const styles = StyleSheet.create({
  well: { paddingVertical: 2, paddingHorizontal: 0, gap: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rowText: { flex: 1, gap: 2 },
  title: { ...mobileType.heading, fontWeight: "500" },
  detail: { ...mobileType.footnote },
  check: { ...mobileType.label },
  hidden: { opacity: 0 },
  dim: { opacity: 0.45 },
  note: { ...mobileType.footnote, paddingHorizontal: 14, paddingVertical: 10 },
  efforts: { flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 },
  effort: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  effortLabel: { ...mobileType.subhead, fontWeight: "500" },
});
