#!/usr/bin/env bash
# Installs the packages of bun.lock in the current folder. An install normally takes seconds, but a
# stalled download once held a Safari job for 13 minutes. So each try has a limit, and an install
# that fails or runs out of time gets one more try. Every job installs through this script, since a
# composite action's steps can set no limit of their own, and macOS has no `timeout` command.
set -uo pipefail

# The seconds that one try may take.
limit="${BUN_INSTALL_LIMIT:-180}"

try() {
  # With job control on, the install leads a process group of its own, so a stop ends the scripts
  # that it started too. A script left behind would write beside the second try.
  set -m
  bun install --frozen-lockfile < /dev/null &
  local install=$!
  set +m
  local start=$SECONDS
  while kill -0 "$install" 2> /dev/null; do
    if [ $((SECONDS - start)) -ge "$limit" ]; then
      echo "::warning::bun install took longer than $limit s, so it was stopped"
      kill -KILL -- "-$install"
      wait "$install" 2> /dev/null
      return 124
    fi
    sleep 0.2
  done
  wait "$install"
}

try && exit 0
echo "::warning::bun install failed, so it runs once more"
try
