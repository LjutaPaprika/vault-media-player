# Vault Pad

Any controller, in Vault and in the games it launches, with **no Steam running and nothing installed on the
computer**: everything travels with the drive.

## Why

Most PC games and several emulators only understand Xbox controllers (XInput). Chromium, which runs Vault's
menus, knows Xbox and PlayStation pads but not, for example, the Steam Controller, which outside Steam acts
as a mouse and keyboard. Steam can translate, but only for games Steam itself launches, and its desktop layout
otherwise adds stray keys and mouse movement. Virtual-controller drivers (ViGEmBus, HidHide) would work, but
they are kernel drivers installed into Windows, Windows-only, and no longer maintained.

[SDL](https://libsdl.org) (zlib licence) reads almost every controller directly (Xbox, PlayStation, Switch,
Steam Controller, 8BitDo, and generic pads through its mapping database) on Windows and macOS. Vault Pad
puts it to work in three places:

1. **Vault's own menus** (done): this helper.
2. **Emulators**: each one switched to its own SDL input, in its settings on the drive.
3. **Windows PC games**: an `xinput` library placed next to the game's program, which answers the game's
   XInput questions with whatever SDL reads. Per-game opt-in, never replaces a file, removes only its own
   (checked by checksum).

## The helper

`vault-pad.c` is a small console program: Vault starts it with the app (`src/main/vaultPad.ts`), reads one line
per change from its stdout (protocol in the file's header; parsed by `src/main/padProtocol.ts`), and stops it
by closing its stdin, so it also quits when Vault is killed. The window's `navigator.getGamepads()` is answered
from it in the browser's standard layout (`src/renderer/src/utils/padBridge.ts`, `padMapping.ts`), so no other
code changed. Face buttons follow their labels (Nintendo's A is A). Without the helper, Chromium's own list is
used as before.

Build: `npm run build:pad` (Windows: Visual Studio Build Tools with C++; macOS: Xcode command line tools).
SDL is downloaded at a pinned version and checked against its SHA-256; the result goes to
`resources/<platform>/vault-pad/` (not in git), which the packaged app carries. `build:win` and `deploy` run it
first.

## The XInput library (native/vault-xinput)

`vault-xinput.dll` is copied, as `xinput1_4.dll` (or `xinput1_3.dll` / `xinput9_1_0.dll`, whichever the
program loads), next to a game's or emulator's program, which then loads it instead of Windows' copy. It
exports Windows' XInput functions at Windows' own ordinals (100 and 108 are looked up by number) and:
- passes every call about a real Xbox controller to Windows' XInput, untouched;
- runs SDL on one thread of its own (started on the first XInput call, never from DllMain) and offers every other
  controller in the free slots, as an Xbox pad (045e:02ff, how SDL-based emulators already saw the user's Xbox
  pad), with rumble;
- keeps controller 1 on standby (connected, at rest) while nothing at all is connected, because many programs
  (Dolphin among them) only look for controllers when Windows announces a new device, and a wireless pad
  waking up announces nothing; a pad that connects takes slot 0 over, a real Xbox pad ends the standby;
- sends XInput calls made by its own SDL straight to Windows' XInput (it may itself be the library SDL loads);
- leaves Raw Input, WGI and GameInput off in its SDL (Raw Input registration is per process and would fight
  the program's own), and sets its hints at override priority so the program's SDL_* environment can't change
  them.
One file, SDL and the C runtime linked in, about 1.9 MB; imports only Windows' own libraries. `VAULT_XINPUT_LOG`
set to a file path logs what it does.

Lesson from the first emulator test: the SDL thread must publish the pad state on every pass. It once waited
for 8 ms without events before publishing; a controller sends events nonstop (its sticks wobble), so presses
arrived late, went missing or stuck.

Status: gopher64 (N64) and Dolphin (Super Smash Bros. Brawl, GameCube pad) work with the Steam Controller,
including one turned on after the game started. Placing the file is by hand for now (backup, add only
where none exists, fingerprint recorded); Vault managing it per game is still to come.

Notes:
- While the helper has a Steam Controller open, its built-in mouse mode is off (its trackpads report nothing
  through SDL's gamepad interface).
- With Steam running, Steam also reads the controller and the Steam button opens Steam; keep Steam closed, or
  set Steam's desktop layout to the Gamepad template so it adds nothing.
- The macOS build steps exist but have not been run yet.
