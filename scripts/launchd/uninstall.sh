#!/bin/zsh
# Stops and removes the launchd agents installed by install.sh. Logs are kept.
set -uo pipefail
DOMAIN="gui/$(id -u)"
for label in com.ps5tracker.amazon com.ps5tracker.tracker com.ps5tracker.caffeinate; do
  launchctl bootout "$DOMAIN/$label" 2>/dev/null && echo "stopped $label"
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
