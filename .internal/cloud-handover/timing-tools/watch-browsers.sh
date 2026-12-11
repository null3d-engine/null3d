#!/bin/zsh
# Logs every test browser's main process every 5 s while the GPU check runs, and whether the
# GPU check's own process tree started it.
T=$1; root=$2
while grep -qv "^exit " <(tail -2 $T/gpu-check-final.log) && ! grep -q "^exit " $T/gpu-check-final.log; do
  for p in $(pgrep -f "Google Chrome for Testing --"); do
    a=$p; mine=no
    while [ -n "$a" ] && [ "$a" -gt 1 ]; do
      [ "$a" = "$root" ] && { mine=yes; break; }
      a=$(ps -o ppid= -p $a | tr -d ' ')
    done
    pp=$(ps -o ppid= -p $p | tr -d ' ')
    echo "$(date +%T) browser $p mine=$mine parent: $(ps -o command= -p $pp | cut -c1-150)"
  done
  perl -e 'select(undef,undef,undef,5)'
done
echo "$(date +%T) watcher end"
