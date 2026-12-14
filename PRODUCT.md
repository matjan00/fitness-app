# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One person: the owner and developer (Polish, reads the UI in English). They lift in the gym and log food in Fitatu. Since 15 Nov 2026 they are cutting to 70 kg: 3 gym sessions a week plus stairs/bike cardio, 1,900 kcal and 130 g protein (from Fitatu), 10,000 steps a day (phone + added by hand), 7.5 h sleep (Garmin). They use the app on an Android phone as an installed PWA: one-handed between sets, and each morning for the weigh-in.

## Product Purpose
"Fit" puts the gym, food totals from Fitatu and the cut plan in one place so the daily routine is logged quickly and judged honestly. Success: every day is logged in seconds, the app tells the truth about whether the cut is on track, and the gym session can be run entirely from the phone.

## Positioning
A personal, rule-based coach built for exactly one training life: a cut with 3 upper-body lifts a week, adaptive maintenance from real weigh-ins, food totals from Fitatu, and a logger that never silently drops sets. It does not try to be a general fitness platform.

## Operating Context
- Gym: live workout logger with set rows, rest timer, carried weights, routine rotation (Upper A/B/C).
- Food: whole-day calories and macros synced from Fitatu every 15 minutes by a Supabase function, plus a Refresh button (FITATU-SETUP.md). Food itself is logged in Fitatu, not in this app; a day can be corrected by hand when Fitatu is wrong.
- Cut plan: daily checklist (weigh-in, steps, sleep, weekly gym count, calories/protein from Fitatu), day status (green/yellow), weekly review with measurements and photos, red flags, progress charts.
- Stats tab, Me/settings screen, backup/export, local-only mode without an account.

## Capabilities and Constraints
- Vanilla JS ES modules + plain CSS in `docs/`, served by GitHub Pages; no build step. Service worker; `node scripts/release.cjs` bumps the version.
- Supabase for login + sync; works offline / local-only.
- Tests: `node --test` (must stay green).
- UI copy stays in English. Light and dark themes follow the phone setting.
- The live workout logger's layout (set rows, rest bar, inputs) is kept structurally; it may be restyled.

## Brand Commitments
- Name: "Fit".
- Voice: blunt but kind, rule-based coach ("Set counts never go down", "Walk breaks are fine"). Honest, never shaming.

## Evidence on Hand
Real personal data lives in the user's account. No testimonials or external claims — none are needed.

## Product Principles
1. Logging must be faster than thinking about it.
2. Tell the truth about the plan; phrase problems as the next action, not as blame.
3. One-handed, glanceable, works on the gym floor.
4. Never lose or silently change the user's data.

## Accessibility & Inclusion
WCAG AA contrast in both themes; respect reduced motion; 44px touch targets in the core loops.
