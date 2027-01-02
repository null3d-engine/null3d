#!/bin/sh
# Opens TestMu's tunnel from its phones to one local page server, runs a command, and closes the tunnel. macOS only.
# Usage: testmu-tunnel.sh <folder of the tunnel program> <port of the page server> <command...>
# The folder holds the program as LT and its SHA-256 as LT.sha256. The command finds the tunnel's name in TUNNEL_NAME.
# The keys reach the program through a named pipe, so no file, log or command line holds them. The sandbox lets
# the program reach this computer alone and look up names, and testmu-gate.ts is its only way to the internet. That proxy lets
# it reach names under lambdatest.com alone, or the name endings in GATE_NAMES, separated by commas.
here=$(cd "$(dirname "$0")" && pwd) || exit 1
from=$PWD
cd "$1" || exit 1
home=$PWD
port=$2; shift 2
case $port in ''|*[!0-9]*) echo "name the port of the page server"; exit 2;; esac
shasum -a 256 -c LT.sha256 > /dev/null || { echo "the program changed"; exit 4; }
name="null3d-$$"
# The program's own small server, which it needs: this one port, on 127.0.0.1 only, for the time of the run.
own=19090
# The proxy that is its only way out.
gate=19091
for p in $own $gate; do lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null && { echo "port $p is in use"; exit 75; }; done
cat > box.sb <<P
(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:$port") (remote ip "localhost:$own") (remote ip "localhost:$gate"))
(allow network-outbound (literal "/private/var/run/mDNSResponder"))
(allow network-bind (local ip "localhost:$own"))
(allow network-inbound (local ip "localhost:$own"))
(deny file-read* (subpath "$HOME") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/Volumes"))
(allow file-read* (subpath "$PWD"))
(allow file-read-metadata)
(deny file-write*)
(allow file-write* (literal "/dev/null") (subpath "$PWD/run"))
P
writer=; proxy=; tunnel=
# Ends the program first, and gives it some seconds to tell the service through the proxy. Then ends the proxy.
stop() {
	trap "" INT TERM HUP
	kill $writer $tunnel 2>/dev/null
	[ -z "$tunnel" ] || for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do kill -0 "$tunnel" 2>/dev/null || break; sleep 1; done
	kill -9 $tunnel 2>/dev/null; kill $proxy 2>/dev/null; [ -z "$tunnel" ] || wait "$tunnel" 2>/dev/null
	cd "$home" && rm -f run/settings.yaml; cat run/stopped.txt 2>/dev/null; echo "$(date +%H:%M:%S) tunnel closed"
}
trap stop EXIT; trap 'exit 130' INT TERM HUP
rm -rf run; mkdir -m 700 run; mkfifo -m 600 run/settings.yaml
( umask 077; printf 'user: "%s"\nkey: "%s"\ntunnelName: "%s"\nallowHosts: "localhost.lambdatest.com"\nmitm: true\nport: "%s"\n' \
	"$(tr -d '\r\n' < "$HOME/.testmu-user")" "$(tr -d '\r\n' < "$HOME/.testmu")" "$name" "$own" > run/settings.yaml ) &
writer=$!
bun "$here/testmu-gate.ts" $gate run/gate.log ${GATE_NAMES:-} & proxy=$!
for i in 1 2 3 4 5 6 7 8 9 10; do lsof -nP -iTCP:$gate -sTCP:LISTEN >/dev/null && break; sleep 0.5; done
( cd run && exec env -i HOME="$PWD" PATH=/usr/bin:/bin sandbox-exec -f ../box.sb ../LT --config settings.yaml --proxy-host 127.0.0.1 --proxy-port "$gate" --proxy-type http ) > run/out.txt 2>&1 &
tunnel=$!
# The addresses on which the program, or anything on its port, listens.
listens() { { lsof -nP -a -p "$(echo $tunnel $(pgrep -P "$tunnel") | tr ' ' ',')" -iTCP -sTCP:LISTEN; lsof -nP -iTCP:$own -sTCP:LISTEN; } 2>/dev/null | awk '$1 != "COMMAND" {print $9}' | sort -u | tr '\n' ' '; }
# The addresses of the local network that the program has connected to, or tries to.
inside() { lsof -nP -a -p "$(echo $tunnel $(pgrep -P "$tunnel") | tr ' ' ',')" -i 2>/dev/null | sed -nE 's/.*->(\[?[0-9a-fA-F.:]+\]?:[0-9]+).*/\1/p' | grep -E '^(10|192\.168|169\.254|172\.(1[6-9]|2[0-9]|3[01])|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\.|^\[?(f[cd]|fe80)' | sort -u | tr '\n' ' '; }
# Ends the program when this script dies without its own clean-up, when it listens on more than 127.0.0.1, and
# when it reaches for the local network. The sandbox and the proxy stop the last one already; this is a second
# guard. The sandbox cannot tell 127.0.0.1 from this computer's other addresses on the program's own port.
( while kill -0 $$ 2>/dev/null && kill -0 "$tunnel" 2>/dev/null; do
	now=$(listens); case $now in ''|"127.0.0.1:$own ") ;; *) echo "stopped: it listens on $now" > run/stopped.txt; break;; esac
	now=$(inside); [ -z "$now" ] || { echo "stopped: it reached for $now" > run/stopped.txt; break; }; sleep 1
done; kill $(pgrep -P "$tunnel") "$tunnel" 2>/dev/null; sleep 3; kill -9 "$tunnel" 2>/dev/null; kill "$proxy" 2>/dev/null ) > /dev/null 2>&1 &
n=0
until grep -qi "start testing" run/out.txt; do
	n=$((n + 1)); kill -0 "$tunnel" 2>/dev/null && [ $n -lt 60 ] || { echo "the tunnel did not open"; sed -E 's/[A-Za-z0-9_]{32,}/(hidden)/g' run/out.txt | tail -15; exit 5; }
	sleep 1
done
echo "$(date +%H:%M:%S) tunnel $name open for port $port"
now=$(listens)
[ "$now" = "127.0.0.1:$own " ] || { echo "the program must listen on 127.0.0.1:$own alone, and it listens on: $now"; exit 6; }
echo "it listens on $now"
grep -qF -f "$HOME/.testmu" run/out.txt && { echo "the program printed the key"; exit 7; }
ps -Ao command= | grep -F -f "$HOME/.testmu" | grep -qv grep && { echo "a command line shows the key"; exit 8; }
# The command runs beside this shell, so that a stop sent to this shell alone reaches it, and the tunnel
# stays open until the command has ended its sessions. A shell starts such a command deaf to Ctrl-C's
# signal, so every stop goes on to it as a plain request to end.
cd "$from" || exit 1
TUNNEL_NAME=$name "$@" <&0 & command=$!
trap 'kill -TERM "$command" 2>/dev/null' INT TERM HUP
while :; do wait "$command"; code=$?; kill -0 "$command" 2>/dev/null || break; done
exit "$code"
