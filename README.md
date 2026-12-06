# Rubik's Cube Solver — make.fun bounty

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/doblemonk/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/doblemonk/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A fast two-phase Rubik's Cube solver that finds short solutions for a set of
10 scrambled 3x3x3 cubes in one run. Built for make.fun's
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?ref=mc0tmh8p) bounty ($150 in USDC).

## How it works

`main.ts` is a single self-contained program (Node 22, no dependencies). It
implements Herbert Kociemba's two-phase algorithm from scratch:

- The six face turns are derived at startup from a 3D rotation model of the
  cube, so no move table is pasted in from anywhere.
- **Phase 1** searches the cube into the G1 subgroup, guided by combined
  slice/flip and slice/twist pruning tables built at run time.
- **Phase 2** finishes the cube inside that subgroup, guided by combined
  slice/corner and slice/edge pruning tables, deepening one step at a time
  so each phase-1 candidate gets its shortest completion.
- Unlike a first-solution solver, it keeps searching within a deterministic
  node budget (15,000,000 nodes per cube) and returns the **shortest**
  solution it finds, trying many phase-1 candidates and picking the best
  total length.

It reads each scrambled cube from `$MAKEFUN_INPUT_DIR/<id>/cube.txt`
(default `/input`) and writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`
(default `/output`). All search budgets are counted in nodes, never in wall
time, so two runs produce byte-identical output.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Practice-set score (kit grade-local, 9.3 s of the 60 s wall budget):
**649,939** — house baseline 585,405. All 10 cubes answered, solutions of
18–21 moves.
