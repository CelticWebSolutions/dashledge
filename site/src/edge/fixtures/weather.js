// Weather is a package widget: its data is snapshots/weather/snapshot.js. Only its page lives here.
import {page, slot} from '../layout.js';
export const pages = [page('weather', 'Weather', 'One', [slot('s-wx', 'weather', {packageSettings: {location: 'Chicago', units: 'fahrenheit', show: 'auto'}})], 30)];
