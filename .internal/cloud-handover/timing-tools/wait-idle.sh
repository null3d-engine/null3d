#!/bin/zsh
# Waits until no test browser or Playwright process runs. Checks every 60 s until the deadline
# (epoch seconds, first argument) or for at most nine minutes in one call, whichever comes first.
deadline=$1
stop=$(( $(date +%s) + 540 ))
busy() { ps axo command | grep -iE "chrome-for-testing|playwright" | grep -v grep | grep -v wait-idle | wc -l | tr -d ' '; }
while true; do
  n=$(busy)
  if [ "$n" = "0" ]; then echo "IDLE at $(date +%T)"; exit 0; fi
  echo "busy ($n procs) at $(date +%T)"
  now=$(date +%s)
  if [ $now -ge $deadline ]; then echo "DEADLINE reached at $(date +%T)"; exit 2; fi
  if [ $now -ge $stop ]; then echo "CHUNK end at $(date +%T)"; exit 1; fi
  perl -e 'select(undef,undef,undef,60)'
done
