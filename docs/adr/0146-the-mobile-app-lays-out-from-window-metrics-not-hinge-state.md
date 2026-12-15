---
status: accepted
---

# The Mobile App lays out from window metrics, not hinge state

## Context

The iPhone Duo arrangements (DESIGN.md "iPhone Duo", ENG-458) chose one or two panes from the
posture that `polaris-hinge` derived from `UIHingeInteraction` status and the window's `.division`
region. On a real Duo the unfolded inner screen rendered the single, folded layout:
- the hinge state is set only by an update callback, so it starts empty and reads as folded;
- the probe attaches once to the window that is key at start and never retries;
- a missing division region also reads as folded, with no fallback.

It had been checked only with unit tests and a dev override, never on hardware or the Duo
simulator. Expo's `expo-hinge` documents the trap: use hinge state for interactions and effects,
not for layout.

We weighed keeping hinge-driven posture and fixing its timing, against T3 Code's approach
(pingdotgg/t3code@9422b58, MIT), which lays out from window metrics.

## Decision

**Layout comes from window metrics: width, horizontal size class, safe area and the `.division`
and occlusion regions. The hinge only says that the device has one and drives half-folded
effects.**

- A full-screen native view publishes the metrics on layout, safe-area and trait changes. The
  first screen waits up to 1 s for them; a device that reports no hinge within 0.25 s has none.
- Two panes when the size class is regular and the usable width is at least 600 pt. The first
  pane ends at the division, so no pane straddles the crease.
- The hinge angle and status come from `expo-hinge`, for the half-folded arrangements only.
- Rotation is allowed on windows with a hinge; other iPhones stay portrait.
- Adapted from T3 Code with its MIT header and an ATTRIBUTION.md entry.

## Consequences

- A late or missing hinge report can no longer trap the app in the folded layout, and any wide
  window (an iPad-class window included) gets two panes.
- "Posture never navigates" (ENG-458) still holds.
- Done means verified on a real Duo and on the Duo simulator. Tracked in ENG-1657.
