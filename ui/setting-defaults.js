// A widget's own defaults for new placements, set on its widget page. A new placement
// starts with them (page-actions.js assignWidget); existing placements keep their own
// values unless the user applies the defaults to every placement. Stored in the layout
// as `settingDefaults[kind]`, so every window sees the same values.
import {settingValues} from './package-settings.js';
import {placements} from './widget-catalog.js';

export const savedDefaults = (config, kind) => config.settingDefaults?.[kind] || null;

// The values a new placement gets: the widget's saved defaults, else the manifest's.
export const defaultValues = (config, kind, schema) => settingValues(schema, savedDefaults(config, kind) || {});

// How many settings a placement has changed from the widget's defaults.
export function differences(schema, values, defaults) {
  return (schema || []).filter(setting => JSON.stringify(values?.[setting.id]) !== JSON.stringify(defaults?.[setting.id])).length;
}

// Save, or with null forget, a widget's defaults.
export function setDefaults(config, kind, values) {
  if (values) (config.settingDefaults ??= {})[kind] = structuredClone(values);
  else if (config.settingDefaults) {
    delete config.settingDefaults[kind];
    if (!Object.keys(config.settingDefaults).length) delete config.settingDefaults;
  }
}

// Give every placement of a widget these values. Returns how many changed.
export function applyEverywhere(config, kind, values) {
  let changed = 0;
  for (const {page, index} of placements(config, kind)) {
    const slot = page.slots[index];
    if (JSON.stringify(slot.packageSettings) !== JSON.stringify(values)) changed++;
    page.slots[index] = {...slot, packageSettings: structuredClone(values)};
  }
  return changed;
}
