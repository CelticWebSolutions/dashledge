import test from 'node:test';
import assert from 'node:assert/strict';
import {savedDefaults, defaultValues, differences, setDefaults, applyEverywhere} from '../ui/setting-defaults.js';
import {assignWidget} from '../ui/page-actions.js';
import {initial, makePage} from '../ui/model.js';

const schema = [
  {id: 'show', type: 'choice', label: 'Show', default: 'queue', options: [{value: 'queue', label: 'Queue'}, {value: 'history', label: 'History'}]},
  {id: 'rows', type: 'number', label: 'Rows', default: 8, min: 1, max: 20},
];

test('a widget’s defaults start new placements and leave existing ones alone', () => {
  const config = initial();
  config.pages = [makePage('Home', 'Two', ['plugin.queue', 'empty'])];
  config.pages[0].slots[0].packageSettings = {show: 'queue', rows: 4};
  assert.equal(savedDefaults(config, 'plugin.queue'), null);
  assert.deepEqual(defaultValues(config, 'plugin.queue', schema), {show: 'queue', rows: 8}, 'the manifest’s, until saved');

  setDefaults(config, 'plugin.queue', {show: 'history', rows: 12});
  assert.deepEqual(defaultValues(config, 'plugin.queue', schema), {show: 'history', rows: 12});
  const placed = assignWidget(config, 'plugin.queue', config.pages[0].slots[1]);
  assert.deepEqual(placed.packageSettings, {show: 'history', rows: 12}, 'a new placement starts with them');
  assert.notEqual(placed.packageSettings, config.settingDefaults['plugin.queue'], 'a copy');
  assert.deepEqual(config.pages[0].slots[0].packageSettings, {show: 'queue', rows: 4}, 'an existing one keeps its own');
  assert.equal(assignWidget(config, 'cpu').packageSettings, undefined, 'widgets without defaults are unchanged');

  setDefaults(config, 'plugin.queue', null);
  assert.equal(config.settingDefaults, undefined, 'forgetting the last one removes the table');
});

test('placements differ from defaults setting by setting, and can all take them', () => {
  assert.equal(differences(schema, {show: 'queue', rows: 8}, {show: 'queue', rows: 8}), 0);
  assert.equal(differences(schema, {show: 'history', rows: 8}, {show: 'queue', rows: 8}), 1);
  const config = initial();
  config.pages = [makePage('Home', 'Two', ['plugin.queue', 'plugin.queue']), makePage('More', 'One', ['plugin.queue'])];
  config.pages[0].slots[0].packageSettings = {show: 'history', rows: 12};
  const values = {show: 'history', rows: 12};
  assert.equal(applyEverywhere(config, 'plugin.queue', values), 2, 'two placements changed');
  assert.ok(config.pages.flatMap(p => p.slots).every(s => JSON.stringify(s.packageSettings) === JSON.stringify(values)));
  config.pages[1].slots[0].packageSettings.rows = 3;
  assert.equal(config.pages[0].slots[0].packageSettings.rows, 12, 'each placement has its own copy');
});
