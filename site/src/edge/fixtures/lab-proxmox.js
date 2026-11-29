// Proxmox is a package widget: its data is snapshots/proxmox/snapshot.js. Its connection and page live here.
import {page, slot} from '../layout.js';
export const sources = [{id: 'lab-pve-foundry', kind: 'proxmox', name: 'Foundry', address: 'https://anvil.lab:8006'}];
export const pages = [page('proxmox', 'Foundry', 'One', [slot('lab-s-proxmox', 'proxmox', {source: 'lab-pve-foundry'})], 62)];
