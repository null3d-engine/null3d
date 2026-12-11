#!/bin/zsh
# Waits until two checks about 60 s apart both find no test browser or Playwright process.
# Stops at the deadline (epoch seconds, first argument) or after nine minutes in one call.
deadline=$1
stop=$(( $(date +%s) + 540 ))
busy() { ps axo command | grep -iE "chrome-for-testing|playwright" | grep -v grep | grep -v wait-quiet | wc -l | tr -d ' '; }
zeros=0
while true; do
  n=$(busy)
  if [ "$n" = "0" ]; then zeros=$((zeros+1)); else zeros=0; fi
  echo "$(date +%T) procs $n, quiet checks in a row $zeros"
  if [ $zeros -ge 2 ]; then echo "QUIET at $(date +%T)"; exit 0; fi
  now=$(date +%s)
  if [ $now -ge $deadline ]; then echo "DEADLINE reached at $(date +%T)"; exit 2; fi
  if [ $now -ge $stop ]; then echo "CHUNK end at $(date +%T)"; exit 1; fi
  perl -e 'select(undef,undef,undef,60)'
done
