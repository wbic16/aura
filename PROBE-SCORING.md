# Probe scoring — the instrument, in the open

The probe places a newcomer into the Wavefront 2 field from ten votes.
The scoring is deliberately simple, and it is recorded here so anyone can
recompute a placement by hand. (Implemented as `scoreProbe` in `app.js`;
verified by `tests/scoring.test.mjs`.)

## The table

Each probe tweet has one primary axis. A vote sets that axis's level:

| # | Author | Axis | Agree | Disagree |
|---|--------|------|-------|----------|
| 1 | @prmshra | 1 Recognition | 4 | 1 |
| 2 | @vgr | 1 Recognition | 4 | 1 |
| 3 | @eshear | 2 Comprehension | 4 | 1 |
| 4 | @pmarca | 3 Consent | 4 | 1 |
| 5 | @sporadicalia | 4 Trust | 4 | **2** |
| 6 | @bitcloud | 5 Reciprocity | 4 | 1 |
| 7 | @neiltyson | 6 Fidelity | 4 | 1 |
| 8 | @codinghorror | 7 Stewardship | 4 | 1 |
| 9 | @megs_io | 8 Horizon | 4 | 1 |
| 10 | @mimi10v3 | 9 Uplift | 4 | 1 |

Why these numbers: each tweet was chosen because it asserts a high-stance
position on its axis (see PROBES.md and the `expected_direction` recorded
with each probe in `probes.json`, taken from the selection record).
Agreement therefore places the voter at the high end of the field's
four levels (4). Disagreement places them at the low end (1) — **except
Trust**: the @sporadicalia tweet's recorded direction says disagreement
implies the guarded, provisional stance (Trust 2–3 on the original 1–5
scale), which quantizes to level 2, not 1.

Recognition has two probes (probed from two directions: universal
standing, and anti-anthropocentrism). Its level is the average of the two
probe levels, rounded half up, minimum 1. Every other axis has exactly
one probe.

## From levels to a cell

The nine levels, in axis order, are the cell coordinate
`a.b.c/d.e.f/g.h.i`. The cell index treats the levels as base-4 digits,
axis 1 most significant: `index = Σ (level_i − 1)·4^(8−i)`, 0–262,143.

## Proximity

Proximity to any placed member (including Will) is Manhattan distance
over the nine levels: 0 (same cell) to 27 (opposite corners). Shown as a
percentage: `round(100 · (1 − d/27))`.

## Honest limits

- This is a ten-question instrument. It produces a first placement, not
  a measurement of a whole person; repositioning exists precisely
  because a position can be wrong.
- The stance axes of Wavefront 1's archive placements are mostly
  default-unmeasured (the archive holds Will's side of the conversations
  only). The probe does not inherit those defaults: a newcomer's levels
  come from their own votes — first-person evidence, which is the thing
  the archive structurally lacks.

Copyright (c) 2026 Phext, Inc.
