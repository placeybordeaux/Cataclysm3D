# Mobile: is a touch interface viable? (2026-12-17)

**Short answer: not as a port of this game. Phones and touch-only tablets get a notice that
points them to a computer (`src/ui/deviceNotice.ts`).** A mobile version would be a separate
product with its own design, not an input layer added to this one.

## What it would take, by layer

| Layer | Today | On a phone | Verdict |
|---|---|---|---|
| Movement + look | WASD + pointer-locked mouse look (`src/core/input.ts`) | Twin virtual sticks, as mobile shooters do | **Doable** (about a week), but feels worse |
| Aiming | Free aim where skill is sway (docs/COMBAT_FEEL.md); RMB ready/aim, LMB fire | Thumb-stick aim with sway is miserable. It needs aim assist, which undoes the design | **Changes the game** |
| Commands | 55 bound actions (`DEFAULT_BINDINGS`, src/ui/keys.ts) plus hotbar 1–0, `+` fast-forward, reading quiz 1–4 | A radial menu or a command drawer for ~55 verbs, and context buttons for the common 6–8 | **Large**: every screen assumes a keyboard shortcut exists |
| Menus | Keyboard-first CDDA windows; ui2 drag-drop inventory, crafting and construction lists; text-dense at 16 px Terminus | A 390 px wide screen fits about 40 monospace columns. The inventory, crafting and vehicle screens need a redesign, not a reflow | **Largest**: most of the UI surface |
| Rendering | Chunk meshing, shadowcast light maps, 3D trees, post. Desktop already misses chunks at 40 mph (docs/PERF.md) | Mobile GPUs and thermals run at roughly a quarter to a tenth of desktop speed. iOS Safari kills tabs at about 1–1.5 GB | **Needs a low profile**: shorter view distance, no shadows, sprite trees. That is weeks of work and an unknown result |
| Download | ~22 MB of game JSON, ~68 MB `dist/` | Acceptable on Wi-Fi, poor on cellular | Minor |
| Session shape | Long sessions, pausing via Esc or pointer-lock loss | Backgrounding, rotation, no Esc key, and losing pointer lock means something else on touch | Medium |

The cheap layers (sticks, buttons, a smaller render profile) only get you a game that technically
runs. The expensive layers (free aim and the CDDA menu density) are the game's identity.
Making them touch-friendly means designing a different game.

## What is viable

* **A tablet with a keyboard and mouse.** It reports `any-pointer: fine`, so it never sees the
  notice. Whether pointer lock and the frame rate hold up depends on the device (untested).
* **A gamepad** is a smaller step than touch, if it's ever wanted: sticks for move and look,
  triggers for fire and aim, a radial menu for verbs. It still leaves the menu problem.

## The notice

* Shown when the primary pointer is coarse, no fine pointer is attached, and the device has
  touch points. It runs **before** the game data downloads.
* "Send link to my computer" opens the share sheet where it exists; otherwise the button
  copies the link. "Try anyway" carries on and is remembered (`cdda3d.deviceNoticeDismissed`).
* `?device=touch` forces it on any machine for QA; `?device=desktop` skips it.
  `?gallery` and `?hangar` skip it.
