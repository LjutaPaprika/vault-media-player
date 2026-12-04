// Vault Pad XInput: an XInput library that a game or emulator loads from its own folder (in place of Windows'
// copy, which only knows Xbox controllers). It answers with Windows' own XInput for real Xbox controllers and
// adds every other controller SDL can read (PlayStation, Switch, Steam Controller, 8BitDo, generic pads) in the
// free controller slots, as Xbox 360 pads, with rumble. One self-contained file (SDL is linked in, the C runtime
// too), so the same file serves as xinput1_4.dll, xinput1_3.dll or xinput9_1_0.dll. Nothing is installed.
//
// How it fits together:
// - On the first XInput call it starts one thread that runs SDL and keeps a table of virtual pads.
// - SDL itself reads Xbox controllers through XInput too. When SDL (on our thread) calls XInput, the call can
//   land in this very file (the program loaded it under the XInput name), so calls from our thread go straight
//   to Windows' XInput. Controllers SDL found through XInput are real Xbox pads the program already sees through
//   Windows, so they are skipped.
// - Windows' XInput slots that hold a real controller stay its own; virtual pads take the free ones.
//
// - Remapping: Vault puts the game's button map in VAULT_PAD_MAP when it launches it (format in remap.h). The map
//   applies to the controllers this file adds; real Xbox controllers answer through Windows, unchanged.
//
// Set VAULT_XINPUT_LOG to a file path to log what it does.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <share.h>
#include <string.h>
#include <SDL3/SDL.h>
#include "remap.h"

#define VX_VERSION "1.1.0"
#define SLOTS 4
#define MAX_VIRTUAL 8

// ── XInput's types (declared here rather than from xinput.h, whose prototypes clash with our exports) ──

typedef struct { WORD wButtons; BYTE bLeftTrigger, bRightTrigger; SHORT sThumbLX, sThumbLY, sThumbRX, sThumbRY; } VX_GAMEPAD;
typedef struct { DWORD dwPacketNumber; VX_GAMEPAD Gamepad; } VX_STATE;
typedef struct { WORD wLeftMotorSpeed, wRightMotorSpeed; } VX_VIBRATION;
typedef struct { BYTE Type, SubType; WORD Flags; VX_GAMEPAD Gamepad; VX_VIBRATION Vibration; } VX_CAPABILITIES;
typedef struct { VX_CAPABILITIES Capabilities; WORD VendorId, ProductId, ProductVersion, unk1; DWORD unk2; } VX_CAPABILITIES_EX;
typedef struct { BYTE BatteryType, BatteryLevel; } VX_BATTERY;
typedef struct { WORD VirtualKey; WCHAR Unicode; WORD Flags; BYTE UserIndex, HidCode; } VX_KEYSTROKE;

#define XI_DPAD_UP 0x0001
#define XI_DPAD_DOWN 0x0002
#define XI_DPAD_LEFT 0x0004
#define XI_DPAD_RIGHT 0x0008
#define XI_START 0x0010
#define XI_BACK 0x0020
#define XI_LTHUMB 0x0040
#define XI_RTHUMB 0x0080
#define XI_LSHOULDER 0x0100
#define XI_RSHOULDER 0x0200
#define XI_GUIDE 0x0400
#define XI_A 0x1000
#define XI_B 0x2000
#define XI_X 0x4000
#define XI_Y 0x8000

// ── Windows' real XInput ──

typedef DWORD(WINAPI *PGetState)(DWORD, VX_STATE *);
typedef DWORD(WINAPI *PSetState)(DWORD, VX_VIBRATION *);
typedef DWORD(WINAPI *PGetCaps)(DWORD, DWORD, VX_CAPABILITIES *);
typedef DWORD(WINAPI *PGetCapsEx)(DWORD, DWORD, DWORD, VX_CAPABILITIES_EX *);
typedef void(WINAPI *PEnable)(BOOL);
typedef DWORD(WINAPI *PGetBattery)(DWORD, BYTE, VX_BATTERY *);
typedef DWORD(WINAPI *PGetKeystroke)(DWORD, DWORD, VX_KEYSTROKE *);
typedef DWORD(WINAPI *PGetAudioIds)(DWORD, LPWSTR, UINT *, LPWSTR, UINT *);
typedef DWORD(WINAPI *PWaitGuide)(DWORD, DWORD, void *);
typedef DWORD(WINAPI *PCancelGuide)(DWORD);
typedef DWORD(WINAPI *PPowerOff)(DWORD);
typedef DWORD(WINAPI *PBusInfo)(DWORD, void *);

static struct {
  HMODULE dll;
  PGetState getState, getStateEx;
  PSetState setState;
  PGetCaps getCaps;
  PGetCapsEx getCapsEx;
  PEnable enable;
  PGetBattery getBattery;
  PGetKeystroke getKeystroke;
  PGetAudioIds getAudioIds;
  PWaitGuide waitGuide;
  PCancelGuide cancelGuide;
  PPowerOff powerOff;
  PBusInfo busInfo;
} real;

// ── Shared state ──

typedef struct {
  bool used;
  SDL_JoystickID id;
  SDL_Gamepad *pad;
  int slot;                // XInput slot it answers in, -1 while all four are taken
  int face[4];             // XInput face bit for SDL's south, east, west, north buttons
  VX_STATE state;
  WORD rumbleLow, rumbleHigh;   // requested by the program
  WORD appliedLow, appliedHigh; // last sent to the controller
  RmResult mapped;         // the map's result for this pad (keys to hold)
  unsigned char keysDown[RM_MAX_KEYS]; // keys this pad holds down right now
  int nkeysDown;
} Virtual;

static CRITICAL_SECTION lock;
static Virtual pads[MAX_VIRTUAL];
static Virtual standbyPad; // controller 1 at rest while nothing is connected (see virtualAt)
static int slotOwner[SLOTS] = { -1, -1, -1, -1 }; // index into pads, or -1
static bool realConnected[SLOTS];
static volatile LONG started;
static HANDLE readyEvent;
static DWORD sdlThreadId;
static BOOL enabled = TRUE;
static FILE *logFile;
static RmMap remap;          // the game's map (VAULT_PAD_MAP), read once when the SDL thread starts
static bool remapOn;         // false: the map is the default, and readPad skips it

static void vlog(const char *fmt, ...) {
  if (!logFile) return;
  va_list ap;
  va_start(ap, fmt);
  SYSTEMTIME t;
  GetLocalTime(&t);
  fprintf(logFile, "%02d:%02d:%02d.%03d ", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
  vfprintf(logFile, fmt, ap);
  fputc('\n', logFile);
  fflush(logFile);
  va_end(ap);
}

static void loadReal(void) {
  wchar_t path[MAX_PATH];
  UINT n = GetSystemDirectoryW(path, MAX_PATH);
  const wchar_t *names[] = { L"\\xinput1_4.dll", L"\\xinput1_3.dll", L"\\xinput9_1_0.dll" };
  for (int i = 0; i < 3 && !real.dll; i++) {
    path[n] = 0;
    wcscat_s(path, MAX_PATH, names[i]);
    real.dll = LoadLibraryW(path);
  }
  if (!real.dll) { vlog("no system XInput found"); return; }
  real.getState = (PGetState)(void *)GetProcAddress(real.dll, "XInputGetState");
  real.getStateEx = (PGetState)(void *)GetProcAddress(real.dll, (LPCSTR)100);
  real.setState = (PSetState)(void *)GetProcAddress(real.dll, "XInputSetState");
  real.getCaps = (PGetCaps)(void *)GetProcAddress(real.dll, "XInputGetCapabilities");
  real.getCapsEx = (PGetCapsEx)(void *)GetProcAddress(real.dll, (LPCSTR)108);
  real.enable = (PEnable)(void *)GetProcAddress(real.dll, "XInputEnable");
  real.getBattery = (PGetBattery)(void *)GetProcAddress(real.dll, "XInputGetBatteryInformation");
  real.getKeystroke = (PGetKeystroke)(void *)GetProcAddress(real.dll, "XInputGetKeystroke");
  real.getAudioIds = (PGetAudioIds)(void *)GetProcAddress(real.dll, "XInputGetAudioDeviceIds");
  real.waitGuide = (PWaitGuide)(void *)GetProcAddress(real.dll, (LPCSTR)101);
  real.cancelGuide = (PCancelGuide)(void *)GetProcAddress(real.dll, (LPCSTR)102);
  real.powerOff = (PPowerOff)(void *)GetProcAddress(real.dll, (LPCSTR)103);
  real.busInfo = (PBusInfo)(void *)GetProcAddress(real.dll, (LPCSTR)104);
}

// ── Mapping ──

/** XInput face bit for each SDL face position, following the printed labels (Nintendo's A is A). */
static void faceBits(SDL_Gamepad *g, int out[4]) {
  const SDL_GamepadButton pos[4] = { SDL_GAMEPAD_BUTTON_SOUTH, SDL_GAMEPAD_BUTTON_EAST, SDL_GAMEPAD_BUTTON_WEST, SDL_GAMEPAD_BUTTON_NORTH };
  const int positional[4] = { XI_A, XI_B, XI_X, XI_Y };
  int seen = 0;
  for (int i = 0; i < 4; i++) {
    switch (SDL_GetGamepadButtonLabel(g, pos[i])) {
      case SDL_GAMEPAD_BUTTON_LABEL_A: case SDL_GAMEPAD_BUTTON_LABEL_CROSS: out[i] = XI_A; break;
      case SDL_GAMEPAD_BUTTON_LABEL_B: case SDL_GAMEPAD_BUTTON_LABEL_CIRCLE: out[i] = XI_B; break;
      case SDL_GAMEPAD_BUTTON_LABEL_X: case SDL_GAMEPAD_BUTTON_LABEL_SQUARE: out[i] = XI_X; break;
      case SDL_GAMEPAD_BUTTON_LABEL_Y: case SDL_GAMEPAD_BUTTON_LABEL_TRIANGLE: out[i] = XI_Y; break;
      default: out[i] = 0; break;
    }
    seen |= out[i];
  }
  // only trust labels that name four different buttons
  if (seen != (XI_A | XI_B | XI_X | XI_Y)) for (int i = 0; i < 4; i++) out[i] = positional[i];
}

static SHORT stickX(Sint16 v) { return v; }
static SHORT stickY(Sint16 v) { return v == -32768 ? 32767 : (SHORT)-v; } // SDL: down positive; XInput: up positive
static BYTE trigger(Sint16 v) { return v <= 0 ? 0 : (BYTE)((v * 255 + 16383) / 32767); }

/** Which of the map's inputs are held, by label; the triggers count as held past XInput's own threshold. */
static void heldInputs(Virtual *p, BYTE lt, BYTE rt, bool held[RM_COUNT]) {
  SDL_Gamepad *g = p->pad;
  memset(held, 0, sizeof(bool) * RM_COUNT);
  const SDL_GamepadButton pos[4] = { SDL_GAMEPAD_BUTTON_SOUTH, SDL_GAMEPAD_BUTTON_EAST, SDL_GAMEPAD_BUTTON_WEST, SDL_GAMEPAD_BUTTON_NORTH };
  for (int i = 0; i < 4; i++) {
    if (!SDL_GetGamepadButton(g, pos[i])) continue;
    switch (p->face[i]) { case XI_A: held[RM_A] = true; break; case XI_B: held[RM_B] = true; break; case XI_X: held[RM_X] = true; break; case XI_Y: held[RM_Y] = true; break; }
  }
  static const struct { SDL_GamepadButton b; int in; } rest[] = {
    { SDL_GAMEPAD_BUTTON_BACK, RM_VIEW }, { SDL_GAMEPAD_BUTTON_GUIDE, RM_GUIDE }, { SDL_GAMEPAD_BUTTON_START, RM_MENU },
    { SDL_GAMEPAD_BUTTON_LEFT_STICK, RM_LS }, { SDL_GAMEPAD_BUTTON_RIGHT_STICK, RM_RS },
    { SDL_GAMEPAD_BUTTON_LEFT_SHOULDER, RM_LB }, { SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER, RM_RB },
    { SDL_GAMEPAD_BUTTON_DPAD_UP, RM_UP }, { SDL_GAMEPAD_BUTTON_DPAD_DOWN, RM_DOWN },
    { SDL_GAMEPAD_BUTTON_DPAD_LEFT, RM_LEFT }, { SDL_GAMEPAD_BUTTON_DPAD_RIGHT, RM_RIGHT },
    // the back paddles: SDL's right/left paddle 1 are the upper ones (R4, L4), paddle 2 the lower (R5, L5)
    { SDL_GAMEPAD_BUTTON_RIGHT_PADDLE1, RM_R4 }, { SDL_GAMEPAD_BUTTON_LEFT_PADDLE1, RM_L4 },
    { SDL_GAMEPAD_BUTTON_RIGHT_PADDLE2, RM_R5 }, { SDL_GAMEPAD_BUTTON_LEFT_PADDLE2, RM_L5 },
  };
  for (size_t i = 0; i < sizeof rest / sizeof rest[0]; i++) if (SDL_GetGamepadButton(g, rest[i].b)) held[rest[i].in] = true;
  held[RM_LT] = lt > RM_TRIGGER_PRESS;
  held[RM_RT] = rt > RM_TRIGGER_PRESS;
}

static void readPad(Virtual *p) {
  SDL_Gamepad *g = p->pad;
  WORD b = 0;
  const SDL_GamepadButton pos[4] = { SDL_GAMEPAD_BUTTON_SOUTH, SDL_GAMEPAD_BUTTON_EAST, SDL_GAMEPAD_BUTTON_WEST, SDL_GAMEPAD_BUTTON_NORTH };
  for (int i = 0; i < 4; i++) if (SDL_GetGamepadButton(g, pos[i])) b |= (WORD)p->face[i];
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_DPAD_UP)) b |= XI_DPAD_UP;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_DPAD_DOWN)) b |= XI_DPAD_DOWN;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_DPAD_LEFT)) b |= XI_DPAD_LEFT;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_DPAD_RIGHT)) b |= XI_DPAD_RIGHT;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_START)) b |= XI_START;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_BACK)) b |= XI_BACK;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_LEFT_STICK)) b |= XI_LTHUMB;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_RIGHT_STICK)) b |= XI_RTHUMB;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_LEFT_SHOULDER)) b |= XI_LSHOULDER;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER)) b |= XI_RSHOULDER;
  if (SDL_GetGamepadButton(g, SDL_GAMEPAD_BUTTON_GUIDE)) b |= XI_GUIDE;
  VX_GAMEPAD n;
  n.wButtons = b;
  n.bLeftTrigger = trigger(SDL_GetGamepadAxis(g, SDL_GAMEPAD_AXIS_LEFT_TRIGGER));
  n.bRightTrigger = trigger(SDL_GetGamepadAxis(g, SDL_GAMEPAD_AXIS_RIGHT_TRIGGER));
  n.sThumbLX = stickX(SDL_GetGamepadAxis(g, SDL_GAMEPAD_AXIS_LEFTX));
  n.sThumbLY = stickY(SDL_GetGamepadAxis(g, SDL_GAMEPAD_AXIS_LEFTY));
  n.sThumbRX = stickX(SDL_GetGamepadAxis(g, SDL_GAMEPAD_AXIS_RIGHTX));
  n.sThumbRY = stickY(SDL_GetGamepadAxis(g, SDL_GAMEPAD_AXIS_RIGHTY));
  if (remapOn) {
    bool held[RM_COUNT];
    heldInputs(p, n.bLeftTrigger, n.bRightTrigger, held);
    rm_apply(&remap, held, n.bLeftTrigger, n.bRightTrigger, &p->mapped);
    n.wButtons = p->mapped.buttons;
    n.bLeftTrigger = p->mapped.lt;
    n.bRightTrigger = p->mapped.rt;
  }
  if (memcmp(&n, &p->state.Gamepad, sizeof n) != 0) {
    // trace button changes (not stick wobble) for the log
    static LONG traced;
    if (logFile && n.wButtons != p->state.Gamepad.wButtons && InterlockedIncrement(&traced) <= 200)
      vlog("pad %u buttons %04x LT %u RT %u L(%d,%d) R(%d,%d)", (unsigned)p->id, n.wButtons, n.bLeftTrigger, n.bRightTrigger, n.sThumbLX, n.sThumbLY, n.sThumbRX, n.sThumbRY);
    p->state.Gamepad = n;
    p->state.dwPacketNumber++;
  }
}

// ── Slots: real controllers keep theirs, virtual pads take the free ones in the order they connected ──

static void assignSlots(void) {
  for (int s = 0; s < SLOTS; s++) {
    int o = slotOwner[s];
    if (o >= 0 && (!pads[o].used || realConnected[s])) { if (pads[o].used) pads[o].slot = -1; slotOwner[s] = -1; }
  }
  for (int i = 0; i < MAX_VIRTUAL; i++) {
    if (!pads[i].used || pads[i].slot >= 0) continue;
    for (int s = 0; s < SLOTS; s++) {
      if (slotOwner[s] < 0 && !realConnected[s]) { slotOwner[s] = i; pads[i].slot = s; vlog("pad %u -> slot %d", (unsigned)pads[i].id, s); break; }
    }
  }
}

static void addPad(SDL_JoystickID id) {
  const char *path = SDL_GetJoystickPathForID(id);
  // found through XInput: a real Xbox pad the program sees through Windows already
  if (path && SDL_strncmp(path, "XInput#", 7) == 0) { vlog("skip %s (real XInput)", path); return; }
  for (int i = 0; i < MAX_VIRTUAL; i++) if (pads[i].used && pads[i].id == id) return;
  SDL_Gamepad *g = SDL_OpenGamepad(id);
  if (!g) return;
  EnterCriticalSection(&lock);
  for (int i = 0; i < MAX_VIRTUAL; i++) {
    if (pads[i].used) continue;
    memset(&pads[i], 0, sizeof pads[i]);
    pads[i].used = true;
    pads[i].id = id;
    pads[i].pad = g;
    pads[i].slot = -1;
    // packet numbers carry on from the standby pad's, so a program reading slot 0 always sees the hand-over
    pads[i].state.dwPacketNumber = standbyPad.state.dwPacketNumber + 1;
    faceBits(g, pads[i].face);
    readPad(&pads[i]);
    assignSlots();
    LeaveCriticalSection(&lock);
    char guid[64];
    SDL_GUIDToString(SDL_GetJoystickGUIDForID(id), guid, sizeof guid);
    // the GUID's 15th byte names the driver: 'h' HIDAPI, 'x' XInput, 0 DirectInput / other
    vlog("add %u '%s' %04x:%04x guid %s path %s mapping %s", (unsigned)id, SDL_GetGamepadName(g), SDL_GetGamepadVendor(g),
         SDL_GetGamepadProduct(g), guid, path ? path : "-", SDL_GetGamepadMapping(g) ? "yes" : "none");
    return;
  }
  LeaveCriticalSection(&lock);
  SDL_CloseGamepad(g);
}

static void syncKeys(Virtual *p, const RmResult *want);

static void removePad(SDL_JoystickID id) {
  SDL_Gamepad *g = NULL;
  EnterCriticalSection(&lock);
  for (int i = 0; i < MAX_VIRTUAL; i++) {
    if (!pads[i].used || pads[i].id != id) continue;
    g = pads[i].pad;
    syncKeys(&pads[i], NULL);   // a pad that goes away lets go of its keys
    // and back: if standby takes over, its state at rest arrives as a new packet (no button left held)
    if (pads[i].state.dwPacketNumber >= standbyPad.state.dwPacketNumber) standbyPad.state.dwPacketNumber = pads[i].state.dwPacketNumber + 1;
    pads[i].used = false;
    pads[i].pad = NULL;
    assignSlots();
    break;
  }
  LeaveCriticalSection(&lock);
  if (g) { SDL_CloseGamepad(g); vlog("del %u", (unsigned)id); }
}

static void refreshReal(void) {
  bool now[SLOTS] = { false };
  if (real.getState) for (int s = 0; s < SLOTS; s++) { VX_STATE st; now[s] = real.getState((DWORD)s, &st) == ERROR_SUCCESS; }
  EnterCriticalSection(&lock);
  bool changed = memcmp(now, realConnected, sizeof now) != 0;
  if (changed) { memcpy(realConnected, now, sizeof now); assignSlots(); }
  LeaveCriticalSection(&lock);
}

// ── Keys: inputs mapped to the keyboard press keys in whatever window has focus (the game) ──

static void sendKey(unsigned char vk, bool down) {
  INPUT in; ZeroMemory(&in, sizeof in);
  in.type = INPUT_KEYBOARD;
  // by scan code: games that read the keyboard through Raw Input or DirectInput see only scan codes
  in.ki.wScan = (WORD)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
  in.ki.dwFlags = KEYEVENTF_SCANCODE | (rm_key_extended(vk) ? KEYEVENTF_EXTENDEDKEY : 0) | (down ? 0 : KEYEVENTF_KEYUP);
  SendInput(1, &in, sizeof in);
}

/** Brings the keys a pad holds in line with its map's result (SDL thread only; want == NULL lets them all go). */
static void syncKeys(Virtual *p, const RmResult *want) {
  int n = want ? want->nkeys : 0;
  for (int i = 0; i < p->nkeysDown; i++) {
    bool keep = false;
    for (int k = 0; k < n; k++) if (want->keys[k] == p->keysDown[i]) keep = true;
    if (!keep) { sendKey(p->keysDown[i], false); p->keysDown[i] = p->keysDown[--p->nkeysDown]; i--; }
  }
  for (int k = 0; k < n; k++) {
    bool have = false;
    for (int i = 0; i < p->nkeysDown; i++) if (p->keysDown[i] == want->keys[k]) have = true;
    if (!have && p->nkeysDown < RM_MAX_KEYS) { sendKey(want->keys[k], true); p->keysDown[p->nkeysDown++] = want->keys[k]; }
  }
}

static void loadMap(void) {
  char text[2048];
  DWORD n = GetEnvironmentVariableA("VAULT_PAD_MAP", text, sizeof text);
  if (n == 0 || n >= sizeof text) { rm_default(&remap); remapOn = false; return; }
  int applied = rm_parse(&remap, text);
  remapOn = !rm_is_default(&remap);
  vlog("map '%s': %d pair(s)%s", text, applied, remapOn ? "" : ", same as the defaults");
}

static DWORD WINAPI sdlThread(LPVOID unused) {
  (void)unused;
  sdlThreadId = GetCurrentThreadId();
  // Controllers only through HIDAPI (PlayStation, Switch, Steam...), DirectInput (generic pads) and XInput (real
  // Xbox pads, skipped). Not Raw Input or WGI / GameInput: Raw Input registration is per process and would
  // fight the program's own, and those would show Xbox pads a second time.
  // OVERRIDE: the program's environment (SDL_* variables meant for its own SDL) must not change ours
  const SDL_HintPriority P = SDL_HINT_OVERRIDE;
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_HIDAPI, "1", P);
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_HIDAPI_STEAM, "1", P);
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_HIDAPI_XBOX, "0", P);
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_RAWINPUT, "0", P);
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_WGI, "0", P);
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_GAMEINPUT, "0", P);
  SDL_SetHintWithPriority(SDL_HINT_XINPUT_ENABLED, "1", P);
  SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, "1", P);
  if (!SDL_Init(SDL_INIT_GAMEPAD)) { vlog("SDL_Init failed: %s", SDL_GetError()); SetEvent(readyEvent); return 0; }
  vlog("SDL %d.%d.%d ready", SDL_MAJOR_VERSION, SDL_MINOR_VERSION, SDL_MICRO_VERSION);
  loadMap();
  refreshReal();
  // pads already plugged in arrive as "added" events: take those before telling the program we're ready
  SDL_Event e;
  Uint64 lastReal = SDL_GetTicks(), readyAt = SDL_GetTicks() + 150;
  bool ready = false;
  for (;;) {
    // Wait for one event (or 4 ms), take everything else already queued, then publish the state. Every pass
    // ends in a publish: a controller sends events nonstop (its sticks wobble a little even when untouched),
    // so waiting for a quiet moment before publishing, as this once did, left presses late or lost entirely.
    if (SDL_WaitEventTimeout(&e, 4)) {
      do {
        if (e.type == SDL_EVENT_GAMEPAD_ADDED) addPad(e.gdevice.which);
        else if (e.type == SDL_EVENT_GAMEPAD_REMOVED) removePad(e.gdevice.which);
      } while (SDL_PollEvent(&e));
    }
    Uint64 now = SDL_GetTicks();
    if (!ready && now >= readyAt) { ready = true; SetEvent(readyEvent); }
    if (now - lastReal >= 1000) { refreshReal(); lastReal = now; }
    // rumble to send, gathered under the lock and sent after it (talking to the controller can take a while,
    // and the program's own XInput calls must never wait on that)
    SDL_Gamepad *rumblePad[MAX_VIRTUAL];
    WORD rumbleLow[MAX_VIRTUAL], rumbleHigh[MAX_VIRTUAL];
    int rumbles = 0;
    EnterCriticalSection(&lock);
    for (int i = 0; i < MAX_VIRTUAL; i++) {
      Virtual *p = &pads[i];
      if (!p->used) continue;
      readPad(p);
      if (p->rumbleLow != p->appliedLow || p->rumbleHigh != p->appliedHigh) {
        p->appliedLow = p->rumbleLow;
        p->appliedHigh = p->rumbleHigh;
        rumblePad[rumbles] = p->pad;
        rumbleLow[rumbles] = p->appliedLow;
        rumbleHigh[rumbles] = p->appliedHigh;
        rumbles++;
      }
    }
    LeaveCriticalSection(&lock);
    // XInput rumble lasts until changed; SDL's needs a duration, so a long one, renewed by any change.
    // (The pad can't be closed meanwhile: only this thread opens and closes them.)
    // keys outside the lock too (only this thread touches them)
    if (remapOn) for (int i = 0; i < MAX_VIRTUAL; i++) if (pads[i].used) syncKeys(&pads[i], &pads[i].mapped);
    for (int i = 0; i < rumbles; i++)
      SDL_RumbleGamepad(rumblePad[i], rumbleLow[i], rumbleHigh[i], (rumbleLow[i] || rumbleHigh[i]) ? 60000 : 0);
  }
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved) {
  (void)inst; (void)reserved;
  if (reason == DLL_PROCESS_ATTACH) {
    // only opening the log here (allowed under the loader lock); everything else waits for the first call
    char logPath[MAX_PATH];
    if (GetEnvironmentVariableA("VAULT_XINPUT_LOG", logPath, MAX_PATH) > 0) logFile = _fsopen(logPath, "a", _SH_DENYNO);
    vlog("Vault Pad XInput %s attached (thread %lu)", VX_VERSION, GetCurrentThreadId());
  }
  return TRUE;
}

/** Starts the SDL thread on first use (never from DllMain), and waits briefly for already-connected pads. */
static void ensureStarted(void) {
  if (InterlockedCompareExchange(&started, 1, 0) == 0) {
    vlog("starting (thread %lu)", GetCurrentThreadId());
    InitializeCriticalSection(&lock);
    loadReal();
    readyEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    HANDLE t = CreateThread(NULL, 0, sdlThread, NULL, 0, NULL);
    if (t) CloseHandle(t);
    WaitForSingleObject(readyEvent, 1500);
    InterlockedExchange(&started, 2);
  } else {
    // another thread is starting it: wait until it's done
    while (started == 1) Sleep(1);
  }
}

static bool onSdlThread(void) { return sdlThreadId != 0 && GetCurrentThreadId() == sdlThreadId; }

// Controller 1 on standby: while no controller at all is connected (no real Xbox pad, no other pad), slot 0
// answers as a connected pad at rest. Many programs (Dolphin among them) only look for controllers when
// Windows announces a new device, and a wireless controller waking up announces nothing (its receiver stays
// plugged in), so one turned on after the program started would otherwise never be seen. A pad that connects
// takes slot 0 over; a real Xbox pad ends the standby. (standbyPad is declared with the shared state above.)

/** The virtual pad answering in this slot (the standby one included), or NULL (call with the lock held). */
static Virtual *virtualAt(DWORD slot) {
  if (slot >= SLOTS) return NULL;
  int o = slotOwner[slot];
  if (o >= 0 && pads[o].used) return &pads[o];
  if (slot != 0) return NULL;
  for (int s = 0; s < SLOTS; s++) if (realConnected[s] || slotOwner[s] >= 0) return NULL;
  return &standbyPad;
}

// ── Exports ──

/** Logs the first few answers per slot and kind, and every change of answer after that. */
static void traceAnswer(const char *what, DWORD slot, const char *who, DWORD rc) {
  static LONG count[8][SLOTS];
  static char last[8][SLOTS];
  if (!logFile || slot >= SLOTS) return;
  int k = (int)(strlen(what) % 8);
  char now = (char)((who[0] == 'v' ? 2 : 0) + (rc == 0 ? 1 : 0));
  if (InterlockedIncrement(&count[k][slot]) <= 3 || last[k][slot] != now) vlog("%s(%lu) -> %s, rc %lu", what, slot, who, rc);
  last[k][slot] = now;
}

static DWORD getState(DWORD slot, VX_STATE *out, bool ex) {
  if (!out) return ERROR_BAD_ARGUMENTS;
  if (onSdlThread()) { PGetState f = ex && real.getStateEx ? real.getStateEx : real.getState; return f ? f(slot, out) : ERROR_DEVICE_NOT_CONNECTED; }
  ensureStarted();
  EnterCriticalSection(&lock);
  Virtual *p = virtualAt(slot);
  traceAnswer(ex ? "GetStateEx" : "GetState", slot, p ? "virtual" : "windows", p ? 0 : 1);
  if (p && logFile) {
    // every ~2 s: how often the program reads, and what it got last
    static LONG reads;
    static DWORD lastReport;
    InterlockedIncrement(&reads);
    DWORD now = GetTickCount();
    if (now - lastReport > 2000) {
      vlog("program read slot %lu %ld times; now buttons %04x packet %lu enabled %d", slot, reads, p->state.Gamepad.wButtons, p->state.dwPacketNumber, enabled);
      reads = 0;
      lastReport = now;
    }
  }
  if (p) {
    *out = p->state;
    if (!ex) out->Gamepad.wButtons &= (WORD)~XI_GUIDE;
    if (!enabled) memset(&out->Gamepad, 0, sizeof out->Gamepad);
    LeaveCriticalSection(&lock);
    return ERROR_SUCCESS;
  }
  LeaveCriticalSection(&lock);
  PGetState f = ex && real.getStateEx ? real.getStateEx : real.getState;
  return f ? f(slot, out) : ERROR_DEVICE_NOT_CONNECTED;
}

DWORD WINAPI vx_GetState(DWORD slot, VX_STATE *out) { return getState(slot, out, false); }
DWORD WINAPI vx_GetStateEx(DWORD slot, VX_STATE *out) { return getState(slot, out, true); }

DWORD WINAPI vx_SetState(DWORD slot, VX_VIBRATION *v) {
  if (!v) return ERROR_BAD_ARGUMENTS;
  if (onSdlThread()) return real.setState ? real.setState(slot, v) : ERROR_DEVICE_NOT_CONNECTED;
  ensureStarted();
  EnterCriticalSection(&lock);
  Virtual *p = virtualAt(slot);
  if (p) {
    p->rumbleLow = enabled ? v->wLeftMotorSpeed : 0;
    p->rumbleHigh = enabled ? v->wRightMotorSpeed : 0;
    LeaveCriticalSection(&lock);
    return ERROR_SUCCESS;
  }
  LeaveCriticalSection(&lock);
  return real.setState ? real.setState(slot, v) : ERROR_DEVICE_NOT_CONNECTED;
}

static void fullCaps(VX_CAPABILITIES *c) {
  memset(c, 0, sizeof *c);
  c->Type = 1;      // XINPUT_DEVTYPE_GAMEPAD
  c->SubType = 1;   // XINPUT_DEVSUBTYPE_GAMEPAD
  c->Flags = 0;
  c->Gamepad.wButtons = 0xF3FF;
  c->Gamepad.bLeftTrigger = c->Gamepad.bRightTrigger = 0xFF;
  c->Gamepad.sThumbLX = c->Gamepad.sThumbLY = c->Gamepad.sThumbRX = c->Gamepad.sThumbRY = -64; // 0xFFC0: every bit the pad resolves
  c->Vibration.wLeftMotorSpeed = c->Vibration.wRightMotorSpeed = 0xFF;
}

DWORD WINAPI vx_GetCapabilities(DWORD slot, DWORD flags, VX_CAPABILITIES *c) {
  if (!c) return ERROR_BAD_ARGUMENTS;
  if (onSdlThread()) return real.getCaps ? real.getCaps(slot, flags, c) : ERROR_DEVICE_NOT_CONNECTED;
  ensureStarted();
  EnterCriticalSection(&lock);
  Virtual *p = virtualAt(slot);
  LeaveCriticalSection(&lock);
  traceAnswer("GetCapabilities", slot, p ? "virtual" : "windows", p ? 0 : 1);
  if (p) { fullCaps(c); return ERROR_SUCCESS; }
  return real.getCaps ? real.getCaps(slot, flags, c) : ERROR_DEVICE_NOT_CONNECTED;
}

DWORD WINAPI vx_GetCapabilitiesEx(DWORD reserved, DWORD slot, DWORD flags, VX_CAPABILITIES_EX *c) {
  if (!c) return ERROR_BAD_ARGUMENTS;
  if (onSdlThread()) return real.getCapsEx ? real.getCapsEx(reserved, slot, flags, c) : ERROR_DEVICE_NOT_CONNECTED;
  ensureStarted();
  EnterCriticalSection(&lock);
  Virtual *p = virtualAt(slot);
  LeaveCriticalSection(&lock);
  traceAnswer("GetCapabilitiesEx", slot, p ? "virtual" : "windows", p ? 0 : 1);
  if (p) {
    memset(c, 0, sizeof *c);
    fullCaps(&c->Capabilities);
    // An Xbox controller as Windows' XInput describes one it can't name more precisely (045e:02ff), which is
    // how SDL-based emulators already saw the user's own Xbox pad: their saved bindings fit this one too.
    c->VendorId = 0x045E;
    c->ProductId = 0x02FF;
    c->ProductVersion = 0x0000;
    return ERROR_SUCCESS;
  }
  return real.getCapsEx ? real.getCapsEx(reserved, slot, flags, c) : ERROR_DEVICE_NOT_CONNECTED;
}

void WINAPI vx_Enable(BOOL on) {
  enabled = on;
  if (real.enable) real.enable(on);
  if (!on && started == 2) {
    EnterCriticalSection(&lock);
    for (int i = 0; i < MAX_VIRTUAL; i++) pads[i].rumbleLow = pads[i].rumbleHigh = 0;
    LeaveCriticalSection(&lock);
  }
}

DWORD WINAPI vx_GetBatteryInformation(DWORD slot, BYTE type, VX_BATTERY *b) {
  if (!b) return ERROR_BAD_ARGUMENTS;
  if (!onSdlThread()) {
    ensureStarted();
    EnterCriticalSection(&lock);
    Virtual *p = virtualAt(slot);
    LeaveCriticalSection(&lock);
    if (p) { b->BatteryType = 1; b->BatteryLevel = 3; return ERROR_SUCCESS; } // wired, full
  }
  return real.getBattery ? real.getBattery(slot, type, b) : ERROR_DEVICE_NOT_CONNECTED;
}

DWORD WINAPI vx_GetKeystroke(DWORD slot, DWORD reserved, VX_KEYSTROKE *k) {
  // virtual pads don't produce keystrokes (programs that use this also read the state)
  if (!onSdlThread()) {
    ensureStarted();
    EnterCriticalSection(&lock);
    Virtual *p = slot == 0xFF ? NULL : virtualAt(slot);
    LeaveCriticalSection(&lock);
    if (p) return ERROR_EMPTY;
  }
  return real.getKeystroke ? real.getKeystroke(slot, reserved, k) : ERROR_DEVICE_NOT_CONNECTED;
}

DWORD WINAPI vx_GetAudioDeviceIds(DWORD slot, LPWSTR render, UINT *renderCount, LPWSTR capture, UINT *captureCount) {
  return real.getAudioIds ? real.getAudioIds(slot, render, renderCount, capture, captureCount) : ERROR_DEVICE_NOT_CONNECTED;
}

DWORD WINAPI vx_GetDSoundAudioDeviceGuids(DWORD slot, GUID *render, GUID *capture) {
  (void)slot;
  if (render) memset(render, 0, sizeof *render);
  if (capture) memset(capture, 0, sizeof *capture);
  return ERROR_DEVICE_NOT_CONNECTED;
}

DWORD WINAPI vx_WaitForGuideButton(DWORD slot, DWORD flags, void *listen) { return real.waitGuide ? real.waitGuide(slot, flags, listen) : ERROR_DEVICE_NOT_CONNECTED; }
DWORD WINAPI vx_CancelGuideButtonWait(DWORD slot) { return real.cancelGuide ? real.cancelGuide(slot) : ERROR_DEVICE_NOT_CONNECTED; }
DWORD WINAPI vx_PowerOffController(DWORD slot) { return real.powerOff ? real.powerOff(slot) : ERROR_DEVICE_NOT_CONNECTED; }
DWORD WINAPI vx_GetBaseBusInformation(DWORD slot, void *info) { return real.busInfo ? real.busInfo(slot, info) : ERROR_DEVICE_NOT_CONNECTED; }

/** Lets Vault recognise its own file without trusting the name alone. */
const char *WINAPI VaultPadXInputVersion(void) { return "Vault Pad XInput " VX_VERSION; }
