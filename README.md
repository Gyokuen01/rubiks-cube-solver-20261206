# Rubik's Cube Solver — make.fun `rubiks-cube-solver-01-run-20261206`

![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![Practice score](https://img.shields.io/badge/practice%20score-653188-brightgreen)

A fast, deterministic 3x3x3 Rubik's Cube solver in a single `main.ts`, built
for the make.fun competition **Build the best Rubik's Cube solver, 6 December
2026** (pot $150).

## Results on the practice set

| | |
|---|---|
| Score (checker, 10 instances) | **653,188 / 1,000,000** |
| House baseline (two-phase 1.0.0) | 585,405 |
| Mean solution length | **20.0 moves** (baseline: 21.8) |
| Instances solved | **10 / 10** |
| Runtime (whole set) | ~12 s on one CPU, well inside the 60 s wall |

Every solution is verified against the kit's checker. Two runs on the same
set write byte-identical outputs.

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch in this
file — no dependencies, no network, no clock:

1. **Phase 1** drives the cube into the subgroup H (corners and edges
   oriented, middle-slice edges in the middle slice) with an IDA\* search
   over the twist / flip / slice coordinates, pruned by exact breadth-first
   distance tables built at startup.
2. **Phase 2** solves inside H with an IDA\* search over corner permutation /
   UD-edge permutation / slice permutation, again pruned by exact BFS tables.
3. For every cube the search enumerates phase-1 states (several deterministic
   move orderings, per-node rotation) and keeps the shortest total solution
   found inside a fixed node budget: a depth-capped DFS first tests whether a
   state has a short phase-2 solution, then an IDA\* refines it to that
   state's shortest. Only improvements on the best total win.

The search is budgeted by **node count, never by the clock**, and every
tie-break uses a fixed-seed generator, so the program is fully deterministic.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input>/<id>/cube.txt` (a 54-letter Kociemba facelet string) and writes
`<output>/<id>/solution.txt` (a space-separated move string in the half-turn
metric) for every instance. Node 22+.

## License

MIT. See [LICENSE](LICENSE).
