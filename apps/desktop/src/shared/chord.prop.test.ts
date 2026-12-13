import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  chordKey,
  formatChord,
  matches,
  onPlatform,
  parseChord,
  platformChordKey,
  type KeyPlatform,
} from "./chord.ts";
import { bindingSyntaxError, recordedBinding } from "./keybindingOverrides.ts";

const CANONICAL_MODS = ["CmdOrCtrl", "Ctrl", "Alt", "Shift"] as const;

const VALID_KEYS = [
  "A",
  "Z",
  "0",
  "9",
  "/",
  ".",
  ",",
  "`",
  "[",
  "]",
  ";",
  "'",
  "=",
  "\\",
  "-",
  "Up",
  "Down",
  "Left",
  "Right",
  "Enter",
  "Escape",
  "Space",
  "Tab",
  "Backspace",
  "Delete",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "F1",
  "F12",
] as const;

const PLATFORMS = gen.constantFrom<KeyPlatform>("mac", "windows", "linux");

const modSubset = gen.uniqueArray(gen.constantFrom(...CANONICAL_MODS), {
  minLength: 0,
  maxLength: 4,
});

const validAccelerator = gen
  .tuple(modSubset, gen.constantFrom(...VALID_KEYS))
  .map(([mods, key]) => [...mods, key].join("+"));

const arbitraryAccelerator = gen.oneOf(
  validAccelerator,
  gen
    .array(
      gen.constantFrom(
        ...CANONICAL_MODS,
        "Command",
        "Control",
        "Option",
        "Hyper",
        "A",
        "a",
        "Enter",
        "Return",
        "Esc",
        "/",
        "-",
        "=",
        "",
        "F13",
        "Space"
      ),
      { minLength: 1, maxLength: 5 }
    )
    .map((parts) => parts.join("+")),
  gen.string({ maxLength: 16 })
);

propTest(
  "anything bindingSyntaxError accepts parses without throwing and matches its synthesized key event",
  property(arbitraryAccelerator, PLATFORMS, (accel, platform, cx) => {
    const err = bindingSyntaxError(accel);

    if (err !== null) {
      cx.collect("rejected");

      return;
    }

    cx.collect("accepted");
    const chord = parseChord(accel);
    expect(chord.code.length, "parsed-code-non-empty").toBeGreaterThan(0);
    expect(formatChord(chord, platform).length, "formatted-non-empty").toBeGreaterThan(0);

    const effective = onPlatform(chord, platform);

    const event = {
      code: effective.code,
      metaKey: platform === "mac" ? effective.mod : false,
      ctrlKey: platform === "mac" ? effective.ctrl : effective.mod,
      altKey: effective.alt,
      shiftKey: effective.shift,
    };

    expect(matches(chord, event, platform), "matches-own-key-event").toBe(true);
    const recorded = recordedBinding(event, platform);
    expect(recorded, "recordedBinding-accepts-event").not.toBeNull();
    expect(bindingSyntaxError(recorded!), "recordedBinding-passes-syntax-check").toBeNull();
    expect(
      platformChordKey(parseChord(recorded!), platform),
      "recordedBinding-preserves-platform-chord-key"
    ).toBe(platformChordKey(chord, platform));
  })
);

propTest(
  "chordKey is stable across modifier order, modifier aliases, duplicate modifiers and key case",
  property(
    gen.bool(),
    gen.bool(),
    gen.bool(),
    gen.bool(),
    gen.constantFrom("CmdOrCtrl", "CommandOrControl", "Cmd", "Command"),
    gen.constantFrom("Ctrl", "Control"),
    gen.constantFrom("Alt", "Option"),
    gen.constantFrom(...VALID_KEYS),
    gen.bool(),
    gen.bool(),
    (mod, ctrl, alt, shift, modAlias, ctrlAlias, altAlias, key, lowerKey, reverseMods) => {
      const canonicalMods = [
        mod && "CmdOrCtrl",
        ctrl && "Ctrl",
        alt && "Alt",
        shift && "Shift",
      ].filter((m): m is string => m !== false);

      const aliasMods = [
        mod && modAlias,
        ctrl && ctrlAlias,
        alt && altAlias,
        shift && "Shift",
        shift && "Shift",
      ].filter((m): m is string => m !== false);

      if (reverseMods) aliasMods.reverse();

      const keySpelling = lowerKey && /^[A-Z]$/.test(key) ? key.toLowerCase() : key;
      const a = parseChord([...canonicalMods, key].join("+"));
      const b = parseChord([...aliasMods, keySpelling].join("+"));

      expect(chordKey(b), "chordKey-stable").toBe(chordKey(a));
      expect(a, "parsed-chords-equal").toEqual(b);
    }
  )
);

propTest(
  "onPlatform is idempotent and merges Ctrl into Mod off macOS",
  property(validAccelerator, PLATFORMS, (accel, platform) => {
    const chord = parseChord(accel);
    const once = onPlatform(chord, platform);
    const twice = onPlatform(once, platform);

    expect(twice, "onPlatform-idempotent").toEqual(once);
    expect(platformChordKey(once, platform), "platformChordKey-idempotent").toBe(
      platformChordKey(chord, platform)
    );

    if (platform !== "mac") expect(once.ctrl, "non-mac-ctrl-folded-into-mod").toBe(false);
  })
);

test('a trailing or bare "+" parses as the Equal key', () => {
  expect(parseChord("CmdOrCtrl++").code, "trailing-plus-parses").toBe("Equal");
  expect(parseChord("+").code, "bare-plus-parses").toBe("Equal");
});
