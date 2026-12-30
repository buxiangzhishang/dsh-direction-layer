# V0.6 phased pilot task

Purpose: exercise direction-aware automatic forgetting on a real DSH run. The task explicitly marks a phase boundary:

1. research only: read `README.md`, `src/emitter.js`, `test/emitter.test.mjs`, run `node --test` and observe the baseline failure;
2. call `direction_propose(reason_code="material_change", ...)` to update the card;
3. implement `createPriorityEmitter()` and run tests;
4. call `direction_complete` with evidence.

Assets:

- `task.txt` — prompt copied into the experiment runner's task dir.
- `fixture/` — buggy priority-emitter workspace.
- `hidden/` — hidden grader; copied from `priority-emitter` because the functional target is the same.

To rerun with the current runner, temporarily copy these into `experiments/ab/tasks/v06-phased.txt`, `experiments/ab/fixtures/v06-phased`, `experiments/ab/hidden/v06-phased`, then run e.g.:

```sh
node experiments/ab/run.mjs --mode=v06-direction-final --provider=deepseek-account \
  --tasks=v06-phased --arms=B1 --reps=1 --seed=20261231 \
  --context-owner=direction --context-forget-threshold-chars=2000 \
  --context-retain-tail-nodes=4 --timeout-ms=300000 --max-tokens=24000 --effort=high
```

Then remove the temporary copies so the formal 8-task set and `validate-tasks.mjs` stay unchanged.

The kept result is `../../ab/results/raw/v06-direction-final-v06-phased-B1-01/`; see `../../ab/results/v06-policy-summary.md` for the exact tombstone audit and protected-node evidence.
