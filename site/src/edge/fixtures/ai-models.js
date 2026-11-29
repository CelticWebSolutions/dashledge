// AI pages: the AI Plan Monitor and the oMLX model server, each full screen. Both are package
// widgets, so their data is in snapshots/plans/ and snapshots/omlx/; only pages and the oMLX
// connection live here. (Weather's page is in weather.js.)
import {page, slot} from '../layout.js';

export const sources = [{id: 'ai-omlx-studio', kind: 'omlx', name: 'Studio', address: 'http://localhost:8000'}];

export const pages = [
  page('plans', 'AI Plans', 'One', [slot('ai-plans', 'plans')], 40),
  page('omlx', 'oMLX', 'One', [slot('ai-omlx', 'omlx', {source: 'ai-omlx-studio'})], 45),
];
