// Media: the Emby package widget, full screen. Its data is snapshots/emby/snapshot.js (an
// invented home server, "Hearth Cinema", playing real titles), with posters from site/tools/fetch-tv.mjs.
import {page, slot} from '../layout.js';

export const sources = [{id: 'media-emby', kind: 'emby', name: 'Hearth Cinema', address: 'http://hearth.local:8096/emby/'}];
export const pages = [page('emby', 'Emby', 'One', [slot('media-s-emby', 'emby', {source: 'media-emby'})], 70)];
