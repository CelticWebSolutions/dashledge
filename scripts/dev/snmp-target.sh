#!/usr/bin/env bash
# Turns a Debian or Ubuntu machine (a Proxmox node, a VM) into an SNMP test agent for
# Dashledge, over ssh, or puts it back.
#
#   scripts/dev/snmp-target.sh [-i ~/.ssh/key] user@host           # set up
#   scripts/dev/snmp-target.sh [-i ~/.ssh/key] user@host --remove  # undo
#
# Setting up installs net-snmp's snmpd and snmp, keeps the machine's snmpd.conf as
# snmpd.conf.dashledge-backup, and answers read-only on UDP 161 to this Mac only:
#   - SNMP v2c with a random community
#   - SNMPv3 users dl-authpriv (SHA-256/AES-128), dl-aes256 (SHA-512/AES-256),
#     dl-aes256sha1 (SHA-1/AES-256), dl-aes256c (SHA-1/AES-256-C), dl-aes192
#     (SHA-1/AES-192), dl-authnopriv (SHA-1), dl-legacy (MD5/AES-128) and dl-noauth.
#     SHA-1 with AES-192/256 is where the key extensions run: Blumenthal for AES-192/256,
#     Reeder for the -C variants.
# The community answers this Mac only. The SNMPv3 users answer anyone on the network who
# has their passphrases, and snmpd listens on every interface, so use a lab machine.
# Passphrases are random, never on a command line, and land in
# ~/.config/dashledge-snmp-test/<host>.env (mode 600) with the agent's own answers for
# sysName, sysDescr, sysObjectID and the interface count, for the live test:
#   DASHLEDGE_SNMP_TEST_HOST=<host> DASHLEDGE_SNMP_TEST_ENV=<that file> \
#     cargo test --manifest-path src-tauri/Cargo.toml snmp_live -- --ignored --nocapture
#
# Unraid has no apt: install the "SNMP" plugin from Community Applications instead, set
# its community, and write COMMUNITY=<it> into the env file by hand (v2c only).
set -euo pipefail

ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10)
if [[ "${1:-}" == "-i" ]]; then
  ssh_opts+=(-i "$2")
  shift 2
fi
target="${1:?usage: snmp-target.sh [-i key] user@host [--remove]}"
mode="${2:-setup}"
host="${target#*@}"
dir="$HOME/.config/dashledge-snmp-test"
env_file="$dir/$host.env"

remote() { ssh "${ssh_opts[@]}" "$target" "sudo bash -s"; }

if [[ "$mode" == "--remove" ]]; then
  remote <<'REMOTE'
set -euo pipefail
systemctl stop snmpd || true
if [[ -f /etc/snmp/snmpd.conf.dashledge-backup ]]; then
  mv /etc/snmp/snmpd.conf.dashledge-backup /etc/snmp/snmpd.conf
fi
# The users snmpd stored from createUser: it rewrites them as usmUser lines whose name
# is hex, and 0x646c2d is "dl-".
sed -i -e '/^createUser dl-/d' -e '/^usmUser [0-9]* [0-9]* 0x[0-9a-fA-F]* 0x646c2d/d' /var/lib/snmp/snmpd.conf 2>/dev/null || true
if [[ -f /etc/snmp/.dashledge-installed ]]; then
  rm -f /etc/snmp/.dashledge-installed
  DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq snmpd >/dev/null
  echo "Removed snmpd, which this script had installed."
else
  systemctl start snmpd && echo "Restored the earlier snmpd.conf and restarted snmpd."
fi
REMOTE
  rm -f "$env_file"
  exit 0
fi

# This Mac's address on the route to the host: the only client snmpd will answer.
iface="$(route -n get "$host" 2>/dev/null | awk '/interface:/{print $2}')"
mac_ip="$(ipconfig getifaddr "$iface" 2>/dev/null || true)"
[[ -n "$mac_ip" ]] || { echo "Can't tell this Mac's address on the route to $host." >&2; exit 1; }

secret() { openssl rand -hex 16; }
mkdir -p "$dir" && chmod 700 "$dir"
umask 077
community="$(secret)"
# Plain variables: macOS ships bash 3.2, which has no associative arrays.
authpriv_auth="$(secret)"; authpriv_priv="$(secret)"
aes256_auth="$(secret)"; aes256_priv="$(secret)"
aes256sha1_auth="$(secret)"; aes256sha1_priv="$(secret)"
aes256c_auth="$(secret)"; aes256c_priv="$(secret)"
aes192_auth="$(secret)"; aes192_priv="$(secret)"
authnopriv_auth="$(secret)"
legacy_auth="$(secret)"; legacy_priv="$(secret)"

# Everything secret travels on ssh's stdin, from a private temporary file, never in argv.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cat > "$work/setup.sh" <<REMOTE
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v snmpd >/dev/null; then
  apt-get update -qq && apt-get install -y -qq snmpd snmp >/dev/null
  touch /etc/snmp/.dashledge-installed
fi
command -v snmpget >/dev/null || apt-get install -y -qq snmp >/dev/null
systemctl stop snmpd
[[ -f /etc/snmp/snmpd.conf.dashledge-backup ]] || cp /etc/snmp/snmpd.conf /etc/snmp/snmpd.conf.dashledge-backup
cat > /etc/snmp/snmpd.conf <<'CONF'
# Dashledge SNMP test agent: scripts/dev/snmp-target.sh. Undo with --remove.
agentAddress udp:161
rocommunity $community $mac_ip/32
rocommunity $community 127.0.0.1
rouser dl-authpriv priv
rouser dl-aes256 priv
rouser dl-aes256sha1 priv
rouser dl-aes256c priv
rouser dl-aes192 priv
rouser dl-authnopriv auth
rouser dl-legacy priv
rouser -s usm dl-noauth noauth
sysLocation Dashledge test agent
sysContact none
CONF
sed -i -e '/^createUser dl-/d' -e '/^usmUser [0-9]* [0-9]* 0x[0-9a-fA-F]* 0x646c2d/d' /var/lib/snmp/snmpd.conf 2>/dev/null || true
cat >> /var/lib/snmp/snmpd.conf <<'USERS'
createUser dl-authpriv SHA-256 "$authpriv_auth" AES "$authpriv_priv"
createUser dl-aes256 SHA-512 "$aes256_auth" AES-256 "$aes256_priv"
createUser dl-aes256sha1 SHA "$aes256sha1_auth" AES-256 "$aes256sha1_priv"
createUser dl-aes256c SHA "$aes256c_auth" AES-256-C "$aes256c_priv"
createUser dl-aes192 SHA "$aes192_auth" AES-192 "$aes192_priv"
createUser dl-authnopriv SHA "$authnopriv_auth"
createUser dl-legacy MD5 "$legacy_auth" AES "$legacy_priv"
createUser dl-noauth
USERS
systemctl enable --now snmpd >/dev/null 2>&1 || systemctl start snmpd
sleep 2
# The agent's own answers, read over localhost with a temporary client config.
conf=\$(mktemp -d)
printf 'defCommunity %s\ndefVersion 2c\n' '$community' > "\$conf/snmp.conf"
get() { SNMPCONFPATH="\$conf" snmpget -Oqv -On -m '' 127.0.0.1 "\$1" | tr -d '"' | sed 's/^\.//'; }
echo "REF_SYSNAME=\$(get 1.3.6.1.2.1.1.5.0)"
echo "REF_SYSDESCR=\$(get 1.3.6.1.2.1.1.1.0)"
echo "REF_SYSOBJECTID=\$(get 1.3.6.1.2.1.1.2.0)"
echo "REF_IFCOUNT=\$(SNMPCONFPATH="\$conf" snmpwalk -Oqv -m '' 127.0.0.1 1.3.6.1.2.1.2.2.1.2 | wc -l | tr -d ' ')"
# Which of the AES-192/256 users this snmpd took (they need net-snmp built with them).
probe() {
  printf 'defSecurityName %s\ndefSecurityLevel authPriv\ndefAuthType %s\ndefPrivType %s\ndefAuthPassphrase %s\ndefPrivPassphrase %s\ndefVersion 3\n' "\$2" "\$3" "\$4" "\$5" "\$6" > "\$conf/snmp.conf"
  if SNMPCONFPATH="\$conf" snmpget -Oqv -m '' 127.0.0.1 1.3.6.1.2.1.1.5.0 >/dev/null 2>&1; then echo "\$1_OK=1"; else echo "\$1_OK=0"; fi
}
probe AES256 dl-aes256 SHA-512 AES-256 '$aes256_auth' '$aes256_priv'
probe AES256SHA1 dl-aes256sha1 SHA AES-256 '$aes256sha1_auth' '$aes256sha1_priv'
probe AES256C dl-aes256c SHA AES-256-C '$aes256c_auth' '$aes256c_priv'
probe AES192 dl-aes192 SHA AES-192 '$aes192_auth' '$aes192_priv'
rm -rf "\$conf"
REMOTE
reference="$(remote < "$work/setup.sh")"

{
  echo "COMMUNITY=$community"
  echo "AUTHPRIV_PROTO=authPriv SHA-256 AES-128"
  echo "AUTHPRIV_AUTH=$authpriv_auth"
  echo "AUTHPRIV_PRIV=$authpriv_priv"
  optional() { # KEY proto auth priv
    if grep -q "^$1_OK=1" <<<"$reference"; then
      echo "$1_PROTO=$2"
      echo "$1_AUTH=$3"
      echo "$1_PRIV=$4"
    fi
  }
  optional AES256 "authPriv SHA-512 AES-256" "$aes256_auth" "$aes256_priv"
  optional AES256SHA1 "authPriv SHA AES-256" "$aes256sha1_auth" "$aes256sha1_priv"
  optional AES256C "authPriv SHA AES-256-C" "$aes256c_auth" "$aes256c_priv"
  optional AES192 "authPriv SHA AES-192" "$aes192_auth" "$aes192_priv"
  echo "AUTHNOPRIV_PROTO=authNoPriv SHA"
  echo "AUTHNOPRIV_AUTH=$authnopriv_auth"
  echo "LEGACY_PROTO=authPriv MD5 AES-128"
  echo "LEGACY_AUTH=$legacy_auth"
  echo "LEGACY_PRIV=$legacy_priv"
  echo "NOAUTH_PROTO=noAuthNoPriv"
  grep '^REF_' <<<"$reference"
} > "$env_file"
chmod 600 "$env_file"

echo "snmpd answers $mac_ip on $host:161."
for key in AES256 AES256SHA1 AES256C AES192; do
  grep -q "^${key}_OK=1" <<<"$reference" || echo "This snmpd refused the ${key} user; the live test leaves it out."
done
echo "Credentials and the agent's answers: $env_file"
