import test from 'node:test';
import assert from 'node:assert/strict';
import {readPairingCode, pairingCodeText, PAIRING_PREFIX} from '../ui/pairing-code.js';

// A code built the way `dashledge-helper pair` builds one: JSON, base64url without padding.
const PEM = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ2VydGlmaWNhdGVGb3JUZXN0czAKBggqhkjOPQQDAjAa\nMRgwFgYDVQQDDA9EYXNobGVkZ2UgSGVscGVy\n-----END CERTIFICATE-----\n';
const TOKEN = 'dlh_' + 'A1b2_C3d4-E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';
const encode = value => PAIRING_PREFIX + Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const code = (over = {}) => encode({v: 1, address: 'https://192.168.1.119:7820', token: TOKEN, caPem: PEM, ...over});

test('a pairing code fills the address, the token and the certificate', () => {
  assert.deepEqual(readPairingCode(code()), {address: 'https://192.168.1.119:7820/', token: TOKEN, caPem: PEM});
  // Pasted with the spaces and line breaks a terminal adds when the line wraps.
  const wrapped = code().replace(/(.{60})/g, '$1\n  ');
  assert.equal(readPairingCode('  ' + wrapped + '\n').token, TOKEN);
  // A host name, and a field a later helper adds, still read.
  assert.equal(readPairingCode(code({address: 'https://studio.local:7820/', name: 'Studio'})).address, 'https://studio.local:7820/');
});

test('a code that is not one, or is damaged, says so', () => {
  const cases = [
    ['', pairingCodeText.notCode],
    [TOKEN, pairingCodeText.notCode],
    ['dlh2.' + code().slice(5), pairingCodeText.notCode],
    [PAIRING_PREFIX, pairingCodeText.damaged],
    [code().slice(0, 80), pairingCodeText.damaged],
    [code() + '!', pairingCodeText.damaged],
    [PAIRING_PREFIX + 'A'.repeat(20000), pairingCodeText.damaged],
    [encode('not json'), pairingCodeText.damaged],
    [encode([1, 2]), pairingCodeText.damaged],
    [encode(Buffer.from([0xff, 0xfe]).toString('latin1')), pairingCodeText.damaged],
    [code({v: 0}), pairingCodeText.damaged],
    [code({v: '1'}), pairingCodeText.damaged],
    [code({v: 2}), pairingCodeText.newer],
    [code({token: 'short'}), pairingCodeText.damaged],
    [code({token: TOKEN + ' x'}), pairingCodeText.damaged],
    [code({token: 42}), pairingCodeText.damaged],
    [code({caPem: 'not a certificate'}), pairingCodeText.damaged],
    [code({caPem: PEM + PEM}), pairingCodeText.damaged],
    // Something other than a certificate in the PEM slot.
    [code({caPem: PEM.replaceAll('CERTIFICATE', 'EC PARAMETERS')}), pairingCodeText.damaged],
  ];
  for (const [text, message] of cases) assert.throws(() => readPairingCode(text), {message}, text.slice(0, 40));
});

test('the address must be a plain https origin', () => {
  for (const address of [
    'http://192.168.1.119:7820', 'https://user:pass@192.168.1.119:7820', 'https://192.168.1.119:7820/v1/system',
    'https://192.168.1.119:7820/?next=1', 'https://192.168.1.119:7820/#x', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', 42, null,
  ]) assert.throws(() => readPairingCode(code({address})), {message: pairingCodeText.address}, String(address));
});

test('no message repeats the code or its token', () => {
  const secrets = [TOKEN, code().slice(5, 40)];
  const bad = [code({v: 2}), code({address: 'http://x'}), code({caPem: 'x'}), code().slice(0, 90), TOKEN];
  for (const text of bad) {
    let message = '';
    try { readPairingCode(text); } catch (error) { message = error.message; }
    assert.ok(Object.values(pairingCodeText).includes(message), message);
    for (const secret of secrets) assert.ok(!message.includes(secret), message);
  }
});
