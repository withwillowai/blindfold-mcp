# The paper: benchmark, attacks and results

This folder belongs to the paper "Blindfolded agents: structure-only tool results in an MCP gateway". All data in it is invented.

| File                     | What it is                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `data.ts`, `tasks.ts`    | Nine data tools, a generator for their data, and 30 tasks with their right answers |
| `views.ts`               | What the agent is told at each step of the ladder                                  |
| `run.ts`                 | The tests that need no model: exposure, masking, wrong queries, the contract, cost |
| `attack.ts`              | The attacks C1 to C14                                                              |
| `live.ts`, `evaluate.sh` | The study with real models                                                         |
| `prototype.js`           | The engine that the paper's numbers come from                                      |
| `public.ts`              | The same tests on the public version in [`../src/core`](../src/core)               |
| `results/`               | What came out                                                                      |

## Tests without a model

You need Node.js 22.18 or later. This takes about a minute and overwrites `results/main.json` and `results/attack.json`.

```sh
npm install
npm run bench
```

To test the public version, run `npm install` in the root folder too, then `npm run bench:public`. It writes to `results/public`. The numbers are the same, except that the public version finds more mistakes before a query runs.

Attack C12 succeeds in both. How a run ends is the one thing a query always tells the agent.

## Study with real models

`npm run tables:pilot` prints the tables of the pilot from `results/pilot.jsonl`, without a key. In that file, rows without `v` are from the first script. Its grader was too strict for questions with a number as the answer, so those rows are left out and the questions were run again. Rows with `error` hit a rate limit and were run again too.

To run the study yourself, move the files you want to replace out of `results/`, because a run continues from what is there. It needs an [OpenRouter](https://openrouter.ai) key and costs real money: about $6 for the pilot and $30 for the study.

```sh
bash evaluate.sh          # the pilot
bash evaluate.sh study    # the full study, then `npm run tables`
```
