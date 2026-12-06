#!/usr/bin/env bash
# e2e/perf/stall.sh <base|work> <label> [reps]  — 60 F0 mobile a +150 ms per lettura, N ripetizioni.
# Classifica: stallo = fallisce sulla riga 94 (schede del Magazzino mai comparse con URL già /inventory).
set -u
cd "$(dirname "$0")/../.."

kind=$1 label=$2 reps=${3:-30} H=~/.bakeryos-nav
mkdir -p $H/stall
curl -s -X POST "http://127.0.0.1:58399/__perf/delay?ms=150" >/dev/null
PERF_STACK=nav bash e2e/perf/run.sh test $kind tests/60-faseF-mobile.spec.ts --project=audit-mobile \
  -g "F0 · navigazione rapida" --repeat-each=$reps --reporter=line > $H/stall/$label.log 2>&1
rc=$?
curl -s -X POST "http://127.0.0.1:58399/__perf/delay?ms=0" >/dev/null
total=$(grep -cE '^\s+[0-9]+\) \[audit-mobile\]' $H/stall/$label.log)
stall=$(grep -cE '60-faseF-mobile.spec.ts:94:' $H/stall/$label.log)
passed=$(grep -oE '[0-9]+ passed' $H/stall/$label.log | tail -1)
failed=$(grep -oE '[0-9]+ failed' $H/stall/$label.log | tail -1)
echo "$label rc=$rc passed=[$passed] failed=[$failed] fail-blocks=$total stall-line94-refs=$stall"
grep -oE '60-faseF-mobile.spec.ts:[0-9]+:' $H/stall/$label.log | sort | uniq -c
rm -rf e2e/artifacts/test-results
