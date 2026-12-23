---
status: accepted
---

# The Mobile App navigates with native iOS navigation

## Context

The Mobile App's navigation was hand-rolled (ENG-458): a reducer stack, a `PanResponder` back
swipe that renders only the top two screens, a floating tab pill with a centre New button, and a
custom sheet system (`sheet/`, 17 sheets) that exists because the shell had no modal layer. No
decision record explained the choice. On an iPhone it reads as "not Apple-like": the back gesture,
tab bar and sheets don't behave like the system's, and they don't pick up iOS 26's Liquid Glass.

We weighed:
- **Expo Router** (native stack on react-native-screens, `NativeTabs`, `formSheet` presentation)
  against **native tabs and sheets only**, keeping the hand-rolled stack, and against **restyling
  the pill** to look native.
- Adopting **T3 Code's patched react-native-screens** up front against starting on stock.

## Decision

**The Mobile App uses Expo Router: a native stack, `NativeTabs` and native form sheets, with as
much system behaviour as iOS offers.**

- Tabs are Sessions, Review and Settings in the system tab bar. New Agent Session is a compose
  button at the top right of Sessions and in a thread's floating chrome, which presets that
  Workspace. The centre New button goes.
- Sessions, Review and Settings get large titles; Sessions gets native search. Session rows get
  swipe actions and native context menus; haptics are the system's.
- Sheets become `formSheet` with detents and the system grabber. A sheet that leaves the screen
  behind lit and live (`scrim={false}`) maps to the largest undimmed detent. Our sheet header and
  footer parts stay.
- Chrome is the system's (Liquid Glass). The Polaris identity (the sky, celestials, type, Starlight)
  stays in screen content; the rise runs in a transparent native header.
- `DuoShell` keeps its arrangements, reading the top route from the router's state.
- We start on stock react-native-screens and patch it only for a problem seen on a device.

## Consequences

- This supersedes DESIGN.md's floating tab pill and instrument sheets (Mobile chrome redesign,
  ENG-534); that section is rewritten to match.
- Deep stacks render every screen, and back gestures match the system's.
- The rise and the Duo arrangements must be re-verified after the migration.
- A screen's late move (a new agent session becoming its thread) waits while a swipe back holds the
  screen or another screen covers it. It lands when the screen is shown again, and never if it goes.
- Tracked in ENG-1658 (stack, tabs) and ENG-1663 (sheets, swipe actions, context menus).
