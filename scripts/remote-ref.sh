# Sourced by release-mac.sh. `remote_ref <ref>…` prints the commit each ref names on
# origin, or nothing when none exists. A lookup that fails, such as on a dropped network,
# is tried again and then stops with a message, so it never reads as "no tag" or as
# "main moved". Call it in an assignment, which `set -e` checks:
#   sha="$(remote_ref refs/heads/main)"
REMOTE_REF_TRIES="${REMOTE_REF_TRIES:-4}"
REMOTE_REF_WAIT="${REMOTE_REF_WAIT:-5}"
remote_ref() {
  local out try
  for ((try = 1; try <= REMOTE_REF_TRIES; try++)); do
    if out="$(git ls-remote origin "$@")"; then
      printf '%s' "$out" | tail -1 | cut -f1
      return 0
    fi
    ((try < REMOTE_REF_TRIES)) && sleep "$((try * REMOTE_REF_WAIT))"
  done
  echo "Couldn't reach GitHub to read $*. Nothing was published; run the release again." >&2
  return 1
}
