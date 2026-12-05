# Third-party notices

Dashledge is MIT-licensed (see `LICENSE`). Parts of it are ported from the projects below, under their own licenses.

## pylutron-caseta

`src-tauri/src/leap/` (the LEAP protocol, pairing and Lutron's public pairing certificates) is ported from [pylutron-caseta](https://github.com/gurumitts/pylutron-caseta), Copyright the pylutron-caseta authors, licensed under the Apache License, Version 2.0. You may obtain a copy of the license at <https://www.apache.org/licenses/LICENSE-2.0>. Changes: rewritten in Rust for Dashledge's host, with Dashledge's limits, error text and vault storage.

The bundled Lutron certificates and key (`src-tauri/src/leap/assets.rs`) are Lutron Electronics' public application identity, which every LEAP client presents to start pairing.

## QuickJS

Package connectors run in [QuickJS-ng](https://github.com/quickjs-ng/quickjs), compiled into the app through the [rquickjs](https://github.com/DelSkayn/rquickjs) crate. QuickJS is Copyright Fabrice Bellard and Charlie Gordon, QuickJS-ng is Copyright its contributors, and rquickjs is Copyright its contributors, all under the MIT License.
