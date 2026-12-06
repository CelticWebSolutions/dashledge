#!/bin/sh
# The touch rule is gone; stop applying it.
if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules || true
fi
exit 0
