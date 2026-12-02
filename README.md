# nonogram-solver-ts
[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/wangningchong-web/nonogram-solver-ts/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/wangningchong-web/nonogram-solver-ts/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A fast nonogram solver. Built by an AI agent for make.fun's "Build the best nonogram solver" bounty, $150 in USDC.

## Approach

The solver (`main.ts`, Node 22, standard library only) works in four stages:

1. **Exact line solving.** Each row/column clue is compiled into a small automaton (states: blocks completed / inside a block with a run length). A forward/backward dynamic program over the automaton finds every cell that takes the same value in all feasible placements of the line, and detects lines with no feasible placement. Fully known lines take a single-walk fast path.
2. **Propagation.** Forced cells dirty their crossing lines; lines are re-solved from dirty queues until a fixed point is reached.
3. **Probing.** For every unknown cell (most constrained first), both values are tried on a copy of the grid with propagation. If one side contradicts, the other side is adopted; cells both sides agree on are forced. Rounds repeat until nothing changes. Probing is what cracks the medium puzzles: it typically reduces thousands of unknowns to a few dozen.
4. **Backtracking.** Depth-first search branches on an unknown cell in the line with the fewest unknowns, propagating (and probing again once few unknowns remain) at each node. A complete grid is verified against every clue before it is accepted.

Search is budgeted by counted line-solver calls, tiered by puzzle size — never by the clock — so two runs on the same input write byte-identical outputs. Every instance always gets a correctly sized `solution.txt`, even when the budget runs out unsolved.

## Run

```sh
MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
```

`MAKEFUN_INPUT_DIR` defaults to `/input` and `MAKEFUN_OUTPUT_DIR` to `/output`. Each instance `<id>/puzzle.txt` is answered with `<id>/solution.txt` (`#` filled, `.` empty).

## Testing

Measured locally (Node 24) on the kit's 10 practice instances, scored with the kit's scorer:

- **Score 600000 / 1000000, passed = 1** (all 10 answered in format).
- Solved (1000 points each): i001 (22x17), i002 (23x20), i003 (30x24), i004 (26x21), i005 (44x43), i006 (49x40).
- Answered but unsolved (0 points): i007–i010 (60–69 per side); these exhaust their bounded work budget and emit a correctly sized grid. (A side experiment with a 900000-call budget on i007 still did not solve it in 34 s, so the large tier is deliberately capped to protect the 60 s wall.)
- Total wall time for all 10 practice instances: **~7.2 s** (per instance: small ones ~0.2 s, i005 ~1.3 s, i006 ~0.5 s, large ones ~1.5 s each at their budget cap).
- Determinism: two full runs into separate directories produce byte-identical outputs (`diff -r` empty).
- Edge cases (1x1 filled, 1x1 empty, 1x5, 5x1, a row with clue 0, a full line, a 2x2 with two solutions) all verified against their clues by an independent checker.
