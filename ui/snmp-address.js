// An SNMP device's address as Dashledge saves it: `snmp://host:port`, port 161 by
// default. The same rules as `connections::snmp_endpoint` in Rust, which checks it
// again; the browser's URL parser can't read a bare `host:port`.
export const SNMP_PORT = 161;

const INVALID = 'Enter the device’s address, such as switch.local or 192.168.1.2:161.';

export function snmpAddress(raw) {
  let rest = String(raw ?? '').trim();
  if (rest.startsWith('snmp://')) rest = rest.slice(7);
  rest = rest.replace(/\/+$/, '');
  if (!rest || rest.length > 260 || /[/?#@\s]/.test(rest)) throw Error(INVALID);
  let host, port;
  const v6 = rest.match(/^\[([0-9a-fA-F:.]+)\](?::(\d+))?$/);
  if (v6) {
    host = '[' + v6[1].toLowerCase() + ']';
    port = v6[2];
  } else {
    const parts = rest.split(':');
    if (parts.length > 2) throw Error(INVALID);
    [host, port] = parts;
    if (parts.length === 2 && !port) throw Error(INVALID);
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(host)) throw Error(INVALID);
    host = host.toLowerCase();
  }
  const number = port === undefined ? SNMP_PORT : Number(port);
  if (port !== undefined && !/^\d{1,5}$/.test(port)) throw Error(INVALID);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw Error(INVALID);
  return 'snmp://' + host + ':' + number;
}

// What the address field shows for a saved address: without the scheme.
export const typedSnmpAddress = saved => String(saved ?? '').replace(/^snmp:\/\//, '');

// SNMPv3 choices, in the names Rust's `usm.rs` parses.
export const SNMP_LEVELS = [
  ['authPriv', 'Authentication and privacy (authPriv)'],
  ['authNoPriv', 'Authentication only (authNoPriv)'],
  ['noAuthNoPriv', 'Neither (noAuthNoPriv)'],
];
export const SNMP_AUTH = [['SHA-256', 'SHA-256'], ['SHA-512', 'SHA-512'], ['SHA-384', 'SHA-384'], ['SHA-224', 'SHA-224'], ['SHA', 'SHA-1'], ['MD5', 'MD5']];
export const SNMP_PRIVACY = [['AES-128', 'AES-128'], ['AES-256', 'AES-256'], ['AES-192', 'AES-192'], ['AES-256-C', 'AES-256, Cisco key extension'], ['AES-192-C', 'AES-192, Cisco key extension']];

// Which SNMPv3 fields a security level asks for.
export const snmpFields = level => ({auth: level !== 'noAuthNoPriv', privacy: level === 'authPriv'});
