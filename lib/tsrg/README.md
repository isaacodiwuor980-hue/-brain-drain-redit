# Which ranking files are live

The app ranks with these only:

| File | Role |
| --- | --- |
| `live-v1.ts` | Feed ranking |
| `weighted-agreement.ts` | Vote weighting and confidence |
| `voter-standing.ts` | Weight of one account's vote |
| `coordination-detector.ts` | Brigade and ring detection |
| `coordination-state.ts` | Reading the stored flags |
| `index.ts` | Server utilities (rate maths, brigade statistics) |

Tier weights are in `../post-tiers.ts`.

Every other file is an experiment or an earlier version with its own tests.
Their formulas and weights differ from the live ones. Do not copy from them,
and do not assume a change there affects what anyone sees.
