# Nonogram solver — make.fun bounty entry

Entry for **"Build the best nonogram solver, 2 December 2026"**
(`nonogram-solver-01-run-20261202`, $150 USDC, 50 places, deadline
2026-12-04 20:00 Beijing time).

## Files

- `main.ts` — the whole solver (plain JavaScript in a `.ts` file, no
  dependencies, no network). Run as `node main.ts` on Node 22.
- `LICENSE` — MIT, copied unchanged from the kit's starter.

## How it runs

The grader runs `node /bot/main.ts` with the set's puzzles at `/input/<id>/`
and a writable `/output`. The solver reads `/input/<id>/puzzle.txt` and
writes `/output/<id>/solution.txt` for every instance in one run
(60 seconds for the whole set of 10, 1 CPU, 512 MB, no network).

Local run on the practice set:

```sh
MAKEFUN_INPUT_DIR=../kit/nonogram-solver-01-run-20261202-kit/practice/input \
MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Input / output format

`puzzle.txt`: line 1 is `<width> <height>`, then one line of block lengths
per row (top to bottom), then one per column (left to right); an empty
line's clue is `0`.

`solution.txt`: one line per row, `#` for a filled cell and `.` for an
empty one, newline after each line. A grid satisfying every row and column
clue scores 1000 points for that instance; anything else scores 0.

## Algorithm (original implementation)

1. **Exact line solving** — forward/backward DP over each row/column's
   block clues finds every cell that is the same in all consistent
   placements.
2. **Propagation** — dirty-line queue, line solving to a fixed point.
3. **Probing** — full passes over the unknown cells; a value that
   contradicts is ruled out, cells both trials agree on are fixed.
4. **Depth-first search** — branch on the row/column with the fewest
   consistent placements (or on a single cell when no line is enumerable),
   propagating after each choice, with shallow probing inside the search.
5. **Deterministic work budget only** (counted line solves, scaled by
   puzzle size). No clock, no randomness, no environment reads: two runs
   produce byte-identical outputs, as the rules require.
6. Always writes a valid-format `solution.txt`, even if the budget runs
   out (unknown cells written as `.`), so every instance stays "answered".

## Local results

- Practice set (kit): **6/10 solved, score 600,000 / 1,000,000**
  (official `grade-local --driver process`: `passed: 1`, slowest execution
  15.2 s of the 60 s budget). House baseline line-guess 1.0.0 scores
  200,000 on the same set, so this entry beats it.
- Three freshly generated sets from the same generator: 6/10, 6/10, 5/10
  (600k / 600k / 500k), each in 7–10 s locally.
- Two consecutive runs on the practice set produce byte-identical outputs.

Known limits: the 60–70-a-side puzzles (4 of 10) are random grids that
line solving leaves almost entirely unknown, and probing finds almost
nothing on them; the search budget is spent failing fast there so the
solvable puzzles still finish well inside the wall budget. On a fresh
draw, a medium (40–50) puzzle is sometimes of the same hard kind
(fresh set 3: 5/10), so the scored set most likely lands at 500k–600k.
