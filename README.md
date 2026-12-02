# Nonogram Solver

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/c/nonogram-solver-01-run-20261202)
[![Node](https://img.shields.io/badge/node-22-green)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A deterministic nonogram solver written for the [make.fun bounty "Build the best nonogram solver, 2 December 2026"](https://make.fun/c/nonogram-solver-01-run-20261202).

One run answers all 10 puzzles of a set within a 60-second wall budget.
Every puzzle is answered in the stated format, so the entry always passes
the gate.

## Method

1. **Exact line solving** by forward/backward dynamic programming, run to a
   fixed point with dirty-line tracking.
2. **Full probing**: every unknown cell is tried both ways; a value that
   contradicts is ruled out, and cells both trials agree on are settled.
3. **Depth-first search** over line solving, branching on the cell of the
   most constrained line, with value order by placement majority on that
   line. The search is incremental: only the lines a branch touched start
   dirty.
4. **Deterministic budgets**: all search limits are counted in units of
   work (line solves), never wall-clock time — no `Date`, no `Math.random`,
   no environment-dependent variation. Two runs on the same set produce
   byte-identical output.

## Practice-set score (kit scorer)

| instance | size | result |
|----------|------|--------|
| i001 | 22×17 | solved |
| i002 | 23×20 | solved |
| i003 | 30×24 | solved |
| i004 | 26×21 | solved |
| i005 | 44×43 | solved |
| i006 | 49×40 | solved |
| i007 | 61×66 | unsolved |
| i008 | 60×67 | unsolved |
| i009 | 65×69 | unsolved |
| i010 | 65×68 | unsolved |

**Score: 600,000 / 1,000,000** (house baseline line-guess 1.0.0: 200,000),
in ~17 s of wall time on the practice set.

## Run locally

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain TypeScript with erasable syntax only (Node 22 runs it
as-is); it uses Node built-ins only and reads nothing outside its input
and output directories.
