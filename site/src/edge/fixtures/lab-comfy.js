// ComfyUI is a package widget: its data is snapshots/comfy/snapshot.js and its finished renders
// are art/lab/comfy/. It pairs two worker connections; the placement holds the first.
import {page, slot} from '../layout.js';
export const sources = [
  {id: 'lab-comfy-atelier', kind: 'comfy', name: 'Atelier', address: 'http://atelier.lab:8188'},
  {id: 'lab-comfy-kiln', kind: 'comfy', name: 'Kiln', address: 'http://kiln.lab:8188'},
];
export const pages = [page('comfy', 'Render Lab', 'One', [slot('lab-s-comfy', 'comfy', {source: 'lab-comfy-atelier'})], 64)];
