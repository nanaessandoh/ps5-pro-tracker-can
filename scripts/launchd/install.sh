#!/bin/zsh
# Installs launchd agents that keep the tracker and the Amazon auto-buyer
# running: started at login, restarted after any exit (crash, OOM, SIGKILL,
# planned memory restart). A third agent keeps the Mac awake (caffeinate -i).
#
#   scripts/launchd/install.sh            install/reload all three
#   scripts/launchd/install.sh tracker    only the tracker (+ caffeinate)
#   scripts/launchd/uninstall.sh          stop and remove them
#
# Logs: ~/Library/Logs/ps5-tracker/{tracker,amazon}.log
# Re-run after changing Node versions: the node path is fixed at install time.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
NODE="$(command -v node)" || { echo "node not found on PATH" >&2; exit 1; }
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/ps5-tracker"
DOMAIN="gui/$(id -u)"
WHICH="${1:-all}"

[[ -f "$REPO/.env" ]] || { echo "Missing $REPO/.env" >&2; exit 1; }
[[ -d "$REPO/node_modules/tsx" ]] || { echo "Run npm install first" >&2; exit 1; }
mkdir -p "$AGENTS" "$LOGS"

xml_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<< "$1"; }

write_agent() { # label, log name, program args...
  local label="$1" log="$2"; shift 2
  local args=""
  for a in "$@"; do args+="    <string>$(xml_escape "$a")</string>"$'\n'; done
  cat > "$AGENTS/$label.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>WorkingDirectory</key><string>$(xml_escape "$REPO")</string>
  <key>ProgramArguments</key>
  <array>
$args  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml_escape "$(dirname "$NODE")"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <!-- At most one restart a minute, so a startup error cannot spin. -->
  <key>ThrottleInterval</key><integer>60</integer>
  <!-- SIGTERM first; shutdown needs up to ~10s to notify and close the browser. -->
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key><string>$(xml_escape "$LOGS/$log.log")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOGS/$log.log")</string>
</dict>
</plist>
PLIST
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  # bootout returns before the old process exits (its shutdown sends a
  # notification first); bootstrap fails with "Input/output error" until it has.
  local waited=0
  while launchctl print "$DOMAIN/$label" >/dev/null 2>&1; do
    (( waited++ < 40 )) || { echo "$label did not stop within 40s" >&2; exit 1; }
    sleep 1
  done
  launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist"
  echo "loaded $label (log: $LOGS/$log.log)"
}

# node --import tsx runs one process (the tsx CLI would add a wrapper process),
# so launchd's SIGTERM reaches our shutdown handler directly.
write_agent com.ps5tracker.caffeinate caffeinate /usr/bin/caffeinate -i
if [[ "$WHICH" == all || "$WHICH" == tracker ]]; then
  write_agent com.ps5tracker.tracker tracker "$NODE" --import tsx src/index.ts
fi
if [[ "$WHICH" == all || "$WHICH" == amazon ]]; then
  write_agent com.ps5tracker.amazon amazon "$NODE" --import tsx src/amazon/index.ts
fi
