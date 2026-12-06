import test from 'node:test';
import assert from 'node:assert/strict';
import {touchscreenOptions, touchId, linuxTouchRule, linuxTouchCommand} from '../ui/touchscreens.js';
import {readFileSync} from 'node:fs';
import {defaults} from '../ui/general.js';

test('Automatic is the default and stands for the Edge', () => {
  assert.equal(defaults.touchVendor, 0);
  assert.equal(defaults.touchProduct, 0);
  const options = touchscreenOptions([{vendor: 0x27c0, product: 0x0859, name: 'Touch', maker: 'Corsair'}], 0, 0);
  assert.deepEqual(options, [['', 'Automatic · XENEON EDGE']]);
});

test('another panel is listed by name and ID', () => {
  const options = touchscreenOptions([{vendor: 0x0eef, product: 0x0001, name: 'eGalaxTouch', maker: 'eGalax Inc.'}], 0, 0);
  assert.deepEqual(options[1], ['3823:1', 'eGalax Inc. eGalaxTouch · 0eef:0001']);
});

test('a chosen panel that is unplugged stays selectable', () => {
  const options = touchscreenOptions([], 0x0eef, 0x0001);
  assert.deepEqual(options.at(-1), ['3823:1', 'Disconnected touchscreen · 0eef:0001']);
  assert.equal(touchId(0x27c0, 0x0859), '27c0:0859');
});

// Settings shows the same rule the .deb installs, so the AppImage gets identical access.
test('the Linux rule for Automatic is the one the .deb ships', () => {
  const shipped = readFileSync(new URL('../src-tauri/linux/70-dashledge-touch.rules', import.meta.url), 'utf8')
    .split('\n').filter(line => line && !line.startsWith('#'));
  assert.deepEqual(shipped, [linuxTouchRule(0, 0)]);
  const conf = JSON.parse(readFileSync(new URL('../src-tauri/tauri.linux.conf.json', import.meta.url), 'utf8'));
  assert.equal(conf.bundle.linux.deb.files['/usr/lib/udev/rules.d/70-dashledge-touch.rules'], 'linux/70-dashledge-touch.rules');
});

test('the Linux rule names a chosen panel, and the command applies it at once', () => {
  assert.match(linuxTouchRule(0x0eef, 0x0001), /id\/vendor}=="0eef", ATTRS{id\/product}=="0001", TAG\+="uaccess"/);
  const command = linuxTouchCommand(0x0eef, 0x0001);
  assert.match(command, /^echo '[^']+' \| sudo tee \/etc\/udev\/rules\.d\/70-dashledge-touch\.rules && /);
  assert.match(command, /udevadm trigger --subsystem-match=input --action=change$/);
});
