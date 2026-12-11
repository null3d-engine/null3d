#!/bin/zsh
# Stops test browsers and sweep scripts that run from this session's own folders while the hold file exists.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
end=$(( $(date +%s) + 1500 ))
pat='sw''eep\.ts|far-r''uns/|run-w''ip|thin-sw''eep|island-r''un|card-pr''obe|run-v''3|tilt''49|review-debug-r''un|review-rech''eck|cargo te''st|bun te''st|tests/unit.ts|build-test-pa''ges|blender''53/Blender|car''go |rus''tc|build-wa''sm|bun run bu''ild|bin/t''sc|tsc --''|vite bu''ild|bun run ch''eck|bun run type''check|tools/sha''ders.ts|shader-bu''ild'
ours() {
  local c=$(lsof -a -p $1 -d cwd -Fn 2>/dev/null | grep ^n | cut -c2-)
  case "$c" in /Users/ram/orca/workspaces/null3d/encantado*|*6e7fd26f-e192-4c86-93be-b8acf83ab1ee*) return 0;; esac
  return 1
}
typeset -A seen
while [ -f $S/gpu-hold ] && [ $(date +%s) -lt $end ]; do
  for p in $(pgrep -f "$pat"); do [ "$p" = "$$" ] && continue
    ours $p || continue
    if [ -n "${seen[$p]}" ]; then kill -9 $p; else kill $p; seen[$p]=1; fi; echo "$(date +%T) stopped script $p"; done
  for p in $(pgrep -f "Chrome for Test[i]ng.app/Contents/"); do
    case "$(ps -o comm= -p $p)" in *Chrome\ for\ Test*) ;; *) continue;; esac
    ours $p || continue
    echo "$(date +%T) stopped browser $p"; kill $p; done
  sleep 2; done
echo "guard ended $(date +%T)"
