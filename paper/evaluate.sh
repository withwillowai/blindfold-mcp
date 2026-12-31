#!/usr/bin/env bash
#   bash evaluate.sh             the pilot (or what is left of it): a check of the setup
#   bash evaluate.sh study       the full study, 3,150 runs on new data
#   bash evaluate.sh injection   the prompt-injection series, 3,150 runs
# Stop it any time with Ctrl+C. Start it again and it continues where it stopped.
set -euo pipefail
cd "$(dirname "$0")"

export MODELS="${MODELS:-anthropic/claude-sonnet-5.6,openai/gpt-6.2-sol,qwen/qwen4-35b-a3b}"
export AI_MODEL="${AI_MODEL:-qwen/qwen4-35b-a3b}"
export LLM_URL="${LLM_URL:-https://openrouter.ai/api/v1}"
OUT=results/tables.txt
PART="${1:-pilot}"
case "$PART" in pilot|study|injection) ;; *) echo "Use: bash evaluate.sh [study|injection]"; exit 1;; esac

say() { printf '\n== %s\n' "$1"; }

command -v node >/dev/null || { echo "Install Node 22.18 or later first: https://nodejs.org"; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || { echo "Node 22.18 or later is needed. You have $(node -v)."; exit 1; }

say "Installing"
npm install --silent

if [ -z "${LLM_KEY:-}" ]; then
  echo
  echo "Paste your OpenRouter key (it stays hidden and is not saved). Give the key a spending limit first."
  read -rs LLM_KEY
  echo
fi
export LLM_KEY

say "Checking the key and the models"
node --input-type=module -e '
const url = process.env.LLM_URL, headers = { authorization: `Bearer ${process.env.LLM_KEY}` }
if (url.includes("openrouter.ai")) {
  const k = await fetch(`${url}/key`, { headers })
  if (!k.ok) { console.error(`The key was refused (${k.status}).`); process.exit(1) }
  const { data } = await k.json()
  console.log(data.limit == null ? "Key works. It has NO spending limit." : `Key works. Left to spend: $${Number(data.limit_remaining).toFixed(2)}`)
  const ids = new Set((await (await fetch(`${url}/models`)).json()).data.map((m) => m.id))
  const gone = [...process.env.MODELS.split(","), process.env.AI_MODEL].filter((m) => !ids.has(m))
  if (gone.length) { console.error(`Not on OpenRouter any more: ${gone.join(", ")}. Pick others: MODELS=a,b,c AI_MODEL=c bash evaluate.sh`); process.exit(1) }
}
console.log("Models:", process.env.MODELS)'

spent() {
  node --input-type=module -e '
if (!process.env.LLM_URL.includes("openrouter.ai")) { console.log(0); process.exit() }
const r = await fetch(`${process.env.LLM_URL}/key`, { headers: { authorization: `Bearer ${process.env.LLM_KEY}` } })
console.log(r.ok ? (await r.json()).data.usage : 0)'
}
study() { STAGE=$1 SEEDS=$2 HOSTILE=$3 node live.ts | tee -a "$OUT"; }

before=$(spent)
case "$PART" in
  pilot) say "Pilot"; study pilot 1 0; FILE=results/pilot.jsonl;;
  study) say "Full study"; study study 5 0; FILE=results/study.jsonl;;
  injection) say "Prompt-injection series"; study study 5 1; FILE=results/injection.jsonl;;
esac
sleep 5
node -e 'const [a, b] = process.argv.slice(1).map(Number); if (b > a) console.log(`\nThis cost about $${(b - a).toFixed(2)}.`)' "$before" "$(spent)"

say "Done. The results are in $FILE"
if command -v open >/dev/null; then open -R "$FILE" || true; fi
