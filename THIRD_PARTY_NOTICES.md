# Third-party notices

F__K Blocks is Copyright (C) 2026 CleanTopic and is licensed under GPL-3.0-or-later (see `LICENSE`).
It bundles or starts the following third-party components as separate programs. Each keeps its own licence;
none of them is modified. Exact versions, source links and SHA-256 sums are in the `provenance.json` files
next to the binaries (`resources/zapret2/`, `resources/macos/`, `resources/vpn/*/`).

## zapret2 (bol-van) — MIT

- Bundled: `winws2.exe`, Lua scripts (Windows). Version v1.0.4, commit 2c21faa80e1acb71ddceb8b49176f266b7d33f05.
- Source: https://github.com/bol-van/zapret2/tree/v1.0.4
- Licence: MIT, Copyright (c) 2016-2026 bol-van. Text: `resources/zapret2/LICENSE.txt`.
- Also bundled, unmodified, from the same release archive (`files/fake/`, SHA-256 in `provenance.json`):
  `resources/zapret2/fake/tls_clienthello_www_google_com.bin`, `quic_initial_www_google_com.bin`, `stun.bin`.
- The automatic strategy search (`src/engine/blockcheck/`) is an independent TypeScript implementation of the
  test order and parameter values of `blockcheck2` from zapret2 (MIT). The MIT notice above applies to that
  derived knowledge.

## zapret / tpws (bol-van) — MIT (macOS, experimental)

- Bundled: `tpws` from zapret v72.13 (`binaries/mac64/tpws`). Source: https://github.com/bol-van/zapret
- Licence: MIT. Text: `resources/macos/LICENSE.txt`.

## WinDivert 2.2.2-A (basil00) — LGPL-3.0 or GPL-2.0, at the recipient's choice

- Bundled: `WinDivert.dll`, `WinDivert64.sys`, unmodified, from the official release.
- Source: https://github.com/basil00/WinDivert/tree/v2.2.2
- Licence text: `resources/zapret2/LICENSE-WINDIVERT.txt`.

## LuaJIT (OpenResty fork) — MIT

- Statically linked into `winws2.exe`. Source: https://github.com/openresty/luajit2/tree/v2.1-20250826
- Licence notice: `resources/zapret2/LICENSE-LUAJIT.txt`.

## Cygwin runtime (`cygwin1.dll`) — LGPL-3.0-or-later with linking exception

- Included unchanged from the zapret2 v1.0.4 release archive. Terms: https://cygwin.com/licensing.html

## sing-box 1.14.10 (SagerNet) — GPL-3.0-or-later (experimental VPN, downloaded separately)

- Started as a separate process, unmodified; the binary is the official release asset
  `sing-box-1.14.10-windows-amd64.zip` (SHA-256 d7511909646e200c4e37ca518755d9c111d890eb41db7314e88c92c5f8005a77);
  on macOS `sing-box-1.14.10-darwin-arm64.tar.gz` (SHA-256 6a50c4b429911288d4a204d26d17030f113bd2158d0aa4493960baba52740675)
  or `sing-box-1.14.10-darwin-amd64.tar.gz` (SHA-256 f76d7c2a27e2034f142d94b59f3fdd986822dc5ed7b970925e2098704731a993).
- Licence: GPL-3.0-or-later with the additional clause that derivative works may not use the application's name
  or imply association with it without prior consent. https://github.com/SagerNet/sing-box/blob/v1.14.10/LICENSE
- Corresponding source of this exact version: https://github.com/SagerNet/sing-box/archive/refs/tags/v1.14.10.tar.gz
  The same source is available on request from the distributor of the package for at least three years.

## AmneziaWG for Windows 3.1.0 — MIT (experimental VPN, downloaded separately)

- Copyright WireGuard LLC and Amnezia contributors. Source: https://github.com/amnezia-vpn/amneziawg-windows-client/tree/3.1.0
- Taken unmodified from `amneziawg-amd64-3.1.0.msi` (SHA-256 a1b48ea8699cd347832a3691d832004574ef8ad65bcf887611ac8acb99b7de8b).
- Wintun (embedded in that client): https://www.wintun.net/ — prebuilt-binaries licence, shipped unmodified.

## Onest font — SIL Open Font License 1.1

- Copyright The Onest Project Authors. Text: `src/renderer/src/fonts/OFL.txt`.

## Silkscreen font — SIL Open Font License 1.1

- Copyright 2001 The Silkscreen Project Authors (https://github.com/googlefonts/silkscreen). Text: `src/renderer/src/fonts/OFL-Silkscreen.txt`.
- Used only for the "beta" badge in the title bar. `src/renderer/src/fonts/Silkscreen-Bold.woff2` is the Bold face from
  Google Fonts, cut to Basic Latin (U+0020–007E) with fonttools; the outlines are unchanged.

## Flowseal/zapret-discord-youtube — MIT

- Copyright (c) 2024-2026 Flowseal (the repository's LICENSE.txt also carries Copyright (c) 2016-2026 bol-van).
  Source: https://github.com/Flowseal/zapret-discord-youtube
- The built-in strategies `flowseal-*` (`src/engine/flowseal.ts`) are the techniques of its `general.bat` and
  `general (ALT*).bat` translated into winws2 arguments. Six data files from Flowseal 2.0.0 are bundled for ALT8 and ALT11.
  See resources/zapret2/LICENSE-FLOWSEAL.txt and provenance.json. The list of probe addresses is adapted from its tests.

## npm dependencies

- Electron, React, Lucide and build tooling are used under their own permissive licences, listed in the
  respective packages (`node_modules/*/LICENSE`).
