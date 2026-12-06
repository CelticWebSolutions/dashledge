#!/bin/sh
# Apply Dashledge's touch rule to an Edge that's already plugged in.
if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules || true
  udevadm trigger --subsystem-match=input --action=change || true
fi
exit 0
