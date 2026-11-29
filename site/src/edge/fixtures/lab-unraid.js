// Unraid is a package widget: its data is snapshots/unraid/snapshot.js. Its connection and page live here.
import {page, slot} from '../layout.js';
export const sources = [{id: 'lab-unraid-vault', kind: 'unraid', name: 'Vault', address: 'http://vault.local:8043/api/v1/'}];
export const pages = [page('unraid', 'Vault', 'One', [slot('lab-s-unraid', 'unraid', {source: 'lab-unraid-vault'})], 60)];
