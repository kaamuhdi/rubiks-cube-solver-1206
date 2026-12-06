# Rubik's Cube Solver — two-phase Kociemba, multi-axis + premoves

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kaamuhdi/rubiks-cube-solver-1206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kaamuhdi/rubiks-cube-solver-1206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Entry for make.fun **"Build the best Rubik's Cube solver, 6 December 2026"**
(`rubiks-cube-solver-01-run-20261206`). Solves a set of 10 scrambled 3×3×3
cubes as short as it can, in the half-turn metric, inside the grader's 60 s
wall budget on 1 CPU.

## How it works

`main.ts` (Node 22, stdlib only, no network, no clock) is a from-scratch
two-phase (Kociemba) solver:

- **Coordinates + pruning tables, built at startup:** corner twist (2,187),
  edge flip (2,048), slice (495), corner/edge permutations (40,320 each),
  slice permutation (24). Phase 1 uses the *combined* (twist × flip) and
  (flip × slice) pruning tables — the separate tables cap the heuristic at 7
  while the true phase-1 depth is ~10, which explodes the search; the
  combined tables are within 0–2 of the true depth. Phase 2 uses combined
  (corner-perm × slice-perm) and (edge-perm × slice-perm) tables.
- **Shortest-first search:** iterative deepening over total length, phase-1
  depth ascending with iterative-deepening phase 2 at each G1 state, keeping
  the shortest solution across all phase-1 depths and many G1 states per
  depth (different G1 states at the same depth vary by 2–3 moves in phase 2).
- **Six views:** the three phase-1 axes (UD, RL, FB) via a facelet
  relabelling derived from 3D coordinates, each also on the inverse cube
  (solve the inverse, invert the solution back).
- **One-move premoves:** solve `p(cube)` shorter, then prepend `p`.
- **Node-count budgets only** (never the wall clock), so the two grader
  executions are byte-identical by construction. A valid first solution is
  found before any improvement work, so no instance ever scores 0.

## Practice result (kit scorer, 10/10 passed)

| | score |
|---|---|
| House baseline (two-phase 1.0.0) | 585,405 |
| This entry | **700,906** |

Solutions are 16–20 moves (practice set). The entry beats the house baseline
by ~115k but sits below the ~805k paid cutoff of the previous run — the
two-phase search space is exhausted at these budgets (verified: 150M+ nodes
per instance finds nothing shorter), so the remaining gap needs exact
optimal search, not more nodes.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt`, writes `/output/<id>/solution.txt` (one move
string per instance). Full practice run: ~21 s wall locally.
