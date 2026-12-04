// Vault Pad: reads every controller SDL knows (Xbox, PlayStation, Switch, Steam Controller, 8BitDo and the
// generic pads in SDL's mapping database) and reports them to Vault, one text line per change, on stdout.
// Vault starts it with the app and stops it by closing stdin. It needs no Steam, no driver and no install:
// the program and SDL3's library sit in Vault's own folder.
//
// Lines out (fields separated by single spaces; the name runs to the end of the line):
//   hello <protocol> <sdl version>
//   add <id> <type> <vendor hex> <product hex> <labels> <name>
//       type: SDL_GamepadType; labels: the SDL_GamepadButtonLabel of the south, east, west and north face
//       buttons as four digits (how Nintendo pads are told apart, to map them by label)
//   del <id>
//   s <id> <buttons hex> <left x> <left y> <right x> <right y> <left trigger> <right trigger>
//       buttons: bit n is SDL_GamepadButton n; sticks -32768..32767 (y down positive); triggers 0..32767
// Lines in:
//   cfg <haptics 0-3> <cursor speed, percent> <trackpad mouse 0/1>
//       haptics: 0 off, 1 low, 2 medium, 3 high
// End of input means quit.
//
// Trackpad mouse (Valve controllers with two trackpads, e.g. the Steam Controller): SDL turns the controller's
// own mouse mode off while it is open, and Steam's desktop layout isn't there without Steam, so the helper
// does the job itself: right pad = cursor (trackball), its click = left click; circling the left pad = scroll
// wheel, its click = right click; with the controller's own haptic ticks and clicks. It stands aside while
// Steam runs (Steam does all of this then). The math is in trackpad.h, checked by trackpad_test.c.

#include <SDL3/SDL.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "trackpad.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>
#endif

#define PROTOCOL 2
#define MAX_PADS 16
/** axis steps (of 32768) a value must move before it counts as a change */
#define JITTER 256

#define VALVE_VENDOR 0x28de
// SDL's button numbers for a Valve controller's pad clicks (SDL_GAMEPAD_BUTTON_TOUCHPAD and MISC2)
#define LEFT_PAD_CLICK 20
#define RIGHT_PAD_CLICK 21
#define LEFT_PAD 0
#define RIGHT_PAD 1
// the controller's haptic command (Valve's controller_structs.h, MsgHapticCommand): report id, side, effect, gain
#define HAPTIC_REPORT 0x82
#define HAPTIC_LEFT 1
#define HAPTIC_RIGHT 2
#define HAPTIC_TICK 1
#define HAPTIC_CLICK 2
/** how often to look for Steam (ms) */
#define STEAM_CHECK_MS 2000

typedef struct {
  SDL_JoystickID id;
  SDL_Gamepad *pad;
  Uint32 buttons;
  Sint16 axes[SDL_GAMEPAD_AXIS_COUNT];
  bool dirty;
  // trackpad mouse (Valve controllers only)
  bool trackpads;
  SDL_hid_device *hid;
  TpMouse mouse;
  TpWheel wheel;
  bool lmb, rmb;          // mouse buttons this pad holds down
} Pad;

static Pad pads[MAX_PADS];
static Uint32 quit_event, cfg_event;

// settings from Vault (cfg line); the defaults match Vault's
static int haptics_level = 2;
static double cursor_speed = 1.0;
static bool mouse_wanted = true;
static bool steam_running = false;

static Pad *find(SDL_JoystickID id) {
  for (int i = 0; i < MAX_PADS; i++) if (pads[i].pad && pads[i].id == id) return &pads[i];
  return NULL;
}

// ---- system mouse and Steam (Windows; other systems: not yet) ------------------------------------------------
#ifdef _WIN32
static void mouse_move(int dx, int dy) {
  INPUT in; ZeroMemory(&in, sizeof in);
  in.type = INPUT_MOUSE; in.mi.dx = dx; in.mi.dy = dy; in.mi.dwFlags = MOUSEEVENTF_MOVE;
  SendInput(1, &in, sizeof in);
}
static void mouse_button(bool left, bool down) {
  INPUT in; ZeroMemory(&in, sizeof in);
  in.type = INPUT_MOUSE;
  in.mi.dwFlags = left ? (down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP) : (down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP);
  SendInput(1, &in, sizeof in);
}
/** units: 120 = one notch, positive = up */
static void mouse_wheel(int units) {
  INPUT in; ZeroMemory(&in, sizeof in);
  in.type = INPUT_MOUSE; in.mi.mouseData = (DWORD)units; in.mi.dwFlags = MOUSEEVENTF_WHEEL;
  SendInput(1, &in, sizeof in);
}
/** Looks through the process list directly (no program is started). */
static bool find_steam(void) {
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return false;
  PROCESSENTRY32W pe; pe.dwSize = sizeof pe;
  bool found = false;
  if (Process32FirstW(snap, &pe)) {
    do { if (_wcsicmp(pe.szExeFile, L"steam.exe") == 0) { found = true; break; } } while (Process32NextW(snap, &pe));
  }
  CloseHandle(snap);
  return found;
}
static const bool mouse_supported = true;
#else
static void mouse_move(int dx, int dy) { (void)dx; (void)dy; }
static void mouse_button(bool left, bool down) { (void)left; (void)down; }
static void mouse_wheel(int units) { (void)units; }
static bool find_steam(void) { return false; }
static const bool mouse_supported = false;
#endif

/** Whether the trackpads drive the mouse right now. */
static bool mouse_active(void) { return mouse_supported && mouse_wanted && !steam_running; }

// per-effect trim in dB, tuned by feel against Steam: the cursor's ticks softer, the wheel's notches firmer
#define TRIM_CURSOR_TICK -4
#define TRIM_WHEEL_NOTCH 3

static void haptic(Pad *p, int side, int effect, int trim) {
  if (!p->hid || haptics_level <= 0 || steam_running) return;
  // gain in dB: low -6, medium 0, high +5, plus the effect's trim
  const int gain = (haptics_level == 1 ? -6 : haptics_level == 3 ? 5 : 0) + trim;
  unsigned char msg[4] = { HAPTIC_REPORT, (unsigned char)side, (unsigned char)effect, (unsigned char)(signed char)gain };
  SDL_hid_write(p->hid, msg, sizeof msg);
}

/** Lets go of any mouse button a pad holds and forgets its fingers (Steam started, settings changed, pad gone). */
static void release_mouse(Pad *p) {
  if (p->lmb) { mouse_button(true, false); p->lmb = false; }
  if (p->rmb) { mouse_button(false, false); p->rmb = false; }
  tp_mouse_reset(&p->mouse);
  tp_wheel_reset(&p->wheel);
}

static void add(SDL_JoystickID id) {
  if (find(id)) return;
  for (int i = 0; i < MAX_PADS; i++) {
    if (pads[i].pad) continue;
    SDL_Gamepad *g = SDL_OpenGamepad(id);
    if (!g) return;
    Pad *p = &pads[i];
    memset(p, 0, sizeof *p);
    p->id = id;
    p->pad = g;
    p->dirty = true;
    tp_mouse_reset(&p->mouse);
    tp_wheel_reset(&p->wheel);
    p->trackpads = SDL_GetGamepadVendor(g) == VALVE_VENDOR && SDL_GetNumGamepadTouchpads(g) >= 2;
    if (p->trackpads) {
      const char *path = SDL_GetGamepadPath(g);
      p->hid = path ? SDL_hid_open_path(path) : NULL;
      if (!p->hid) fprintf(stderr, "no haptics for %s: %s\n", path ? path : "(no path)", SDL_GetError());
    }
    const char *name = SDL_GetGamepadName(g);
    printf("add %u %d %04x %04x %d%d%d%d %s\n", (unsigned)id, (int)SDL_GetGamepadType(g),
           SDL_GetGamepadVendor(g), SDL_GetGamepadProduct(g),
           (int)SDL_GetGamepadButtonLabel(g, SDL_GAMEPAD_BUTTON_SOUTH), (int)SDL_GetGamepadButtonLabel(g, SDL_GAMEPAD_BUTTON_EAST),
           (int)SDL_GetGamepadButtonLabel(g, SDL_GAMEPAD_BUTTON_WEST), (int)SDL_GetGamepadButtonLabel(g, SDL_GAMEPAD_BUTTON_NORTH),
           name ? name : "Controller");
    return;
  }
}

static void del(SDL_JoystickID id) {
  Pad *p = find(id);
  if (!p) return;
  release_mouse(p);
  if (p->hid) { SDL_hid_close(p->hid); p->hid = NULL; }
  SDL_CloseGamepad(p->pad);
  p->pad = NULL;
  printf("del %u\n", (unsigned)id);
}

static double ms(Uint64 ns) { return (double)ns / 1e6; }

/** Sends the wheel notch due now, if any, with a tick for each, as Steam does. */
static void scroll(Pad *p, double now) {
  int n = tp_wheel_notch(&p->wheel, now);
  if (!n) return;
  mouse_wheel(n > 0 ? -120 : 120);    // positive notches scroll down; Windows' positive wheel is up
  haptic(p, HAPTIC_LEFT, HAPTIC_TICK, TRIM_WHEEL_NOTCH);
}

static void pad_touch(const SDL_GamepadTouchpadEvent *t) {
  Pad *p = find(t->which);
  if (!p || !p->trackpads || t->finger != 0 || !mouse_active()) return;
  double now = ms(t->timestamp);
  bool down = t->type == SDL_EVENT_GAMEPAD_TOUCHPAD_DOWN, up = t->type == SDL_EVENT_GAMEPAD_TOUCHPAD_UP;
  if (t->touchpad == RIGHT_PAD) {
    if (down) tp_mouse_down(&p->mouse, t->x, t->y, now);
    else if (up) tp_mouse_up(&p->mouse, now);
    else {
      TpMove m = tp_mouse_move(&p->mouse, t->x, t->y, now, cursor_speed);
      if (m.dx || m.dy) mouse_move(m.dx, m.dy);
      if (m.ticks) haptic(p, HAPTIC_RIGHT, HAPTIC_TICK, TRIM_CURSOR_TICK);
    }
  } else if (t->touchpad == LEFT_PAD) {
    if (down) tp_wheel_down(&p->wheel);
    else if (up) tp_wheel_up(&p->wheel);
    else tp_wheel_move(&p->wheel, t->x, t->y, now);
    scroll(p, now);
  }
}

static void pad_click(Pad *p, int button, bool down, Uint64 timestamp) {
  if (!p->trackpads || !mouse_active()) return;
  double now = ms(timestamp);
  if (button == RIGHT_PAD_CLICK) {
    tp_mouse_click(&p->mouse, now);
    if (down != p->lmb) { mouse_button(true, down); p->lmb = down; }
    if (down) haptic(p, HAPTIC_RIGHT, HAPTIC_CLICK, 0);
  } else if (button == LEFT_PAD_CLICK) {
    tp_wheel_click(&p->wheel, now);
    if (down != p->rmb) { mouse_button(false, down); p->rmb = down; }
    if (down) haptic(p, HAPTIC_LEFT, HAPTIC_CLICK, 0);
  }
}

static bool any_glide(void) {
  for (int i = 0; i < MAX_PADS; i++) if (pads[i].pad && (pads[i].mouse.gliding || tp_wheel_owes(&pads[i].wheel))) return true;
  return false;
}

static void glide(void) {
  double now = ms(SDL_GetTicksNS());
  for (int i = 0; i < MAX_PADS; i++) {
    Pad *p = &pads[i];
    if (!p->pad) continue;
    if (tp_wheel_owes(&p->wheel)) scroll(p, now);    // notches still owed after a quick swipe
    if (!p->mouse.gliding) continue;
    TpMove m;
    tp_mouse_glide(&p->mouse, now, &m);
    if (m.dx || m.dy) mouse_move(m.dx, m.dy);
  }
}

static void set_mouse_state(bool was_active) {
  if (was_active && !mouse_active()) for (int i = 0; i < MAX_PADS; i++) if (pads[i].pad) release_mouse(&pads[i]);
}

// Reads Vault's settings lines; end of stdin (Vault closed it, or Vault is gone) means quit.
static int SDLCALL watch_stdin(void *unused) {
  (void)unused;
  char buf[128];
  while (fgets(buf, sizeof buf, stdin)) {
    int h, s, m;
    if (SDL_sscanf(buf, "cfg %d %d %d", &h, &s, &m) == 3) {
      SDL_Event e;
      SDL_zero(e);
      e.type = cfg_event;
      e.user.code = h;
      e.user.data1 = (void *)(intptr_t)s;
      e.user.data2 = (void *)(intptr_t)m;
      SDL_PushEvent(&e);
    }
  }
  SDL_Event e;
  SDL_zero(e);
  e.type = quit_event;
  SDL_PushEvent(&e);
  return 0;
}

int main(int argc, char **argv) {
  (void)argc; (void)argv;
  // The Steam Controller is read directly (this also switches off its mouse-and-keys mode while open).
  SDL_SetHint(SDL_HINT_JOYSTICK_HIDAPI_STEAM, "1");
  // No window: events must arrive regardless of which program is in front.
  SDL_SetHint(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, "1");
  if (!SDL_Init(SDL_INIT_GAMEPAD)) {
    fprintf(stderr, "SDL_Init failed: %s\n", SDL_GetError());
    return 1;
  }
  quit_event = SDL_RegisterEvents(2);
  cfg_event = quit_event + 1;
  steam_running = find_steam();
  Uint64 steam_checked = SDL_GetTicks();
  printf("hello %d %d.%d.%d\n", PROTOCOL, SDL_MAJOR_VERSION, SDL_MINOR_VERSION, SDL_MICRO_VERSION);
  fflush(stdout);
  SDL_DetachThread(SDL_CreateThread(watch_stdin, "stdin", NULL));

  bool running = true;
  SDL_Event e;
  while (running) {
    // a gliding cursor needs steady steps; otherwise wake for events, and now and then to look for Steam
    if (SDL_WaitEventTimeout(&e, any_glide() ? 8 : STEAM_CHECK_MS)) {
      do {
        if (e.type == quit_event || e.type == SDL_EVENT_QUIT) { running = false; break; }
        if (e.type == cfg_event) {
          bool was = mouse_active();
          int h = e.user.code, s = (int)(intptr_t)e.user.data1;
          haptics_level = h < 0 ? 0 : h > 3 ? 3 : h;
          cursor_speed = (s < 25 ? 25 : s > 400 ? 400 : s) / 100.0;
          mouse_wanted = (int)(intptr_t)e.user.data2 != 0;
          set_mouse_state(was);
          continue;
        }
        switch (e.type) {
          case SDL_EVENT_GAMEPAD_ADDED: add(e.gdevice.which); break;
          case SDL_EVENT_GAMEPAD_REMOVED: del(e.gdevice.which); break;
          case SDL_EVENT_GAMEPAD_BUTTON_DOWN:
          case SDL_EVENT_GAMEPAD_BUTTON_UP: {
            Pad *p = find(e.gbutton.which);
            if (!p || e.gbutton.button >= 32) break;
            Uint32 bit = 1u << e.gbutton.button;
            p->buttons = e.gbutton.down ? (p->buttons | bit) : (p->buttons & ~bit);
            p->dirty = true;
            pad_click(p, e.gbutton.button, e.gbutton.down, e.gbutton.timestamp);
            break;
          }
          case SDL_EVENT_GAMEPAD_AXIS_MOTION: {
            Pad *p = find(e.gaxis.which);
            if (!p || e.gaxis.axis >= SDL_GAMEPAD_AXIS_COUNT) break;
            // A stick at rest wobbles by a few dozen steps; report a change only once it is past that
            // (and always the ends and the centre, so full tilt and letting go are exact).
            int v = e.gaxis.value, was = p->axes[e.gaxis.axis];
            int diff = v > was ? v - was : was - v;
            if (diff < JITTER && v != 32767 && v != -32768 && v != 0) break;
            p->axes[e.gaxis.axis] = (Sint16)v;
            p->dirty = true;
            break;
          }
          case SDL_EVENT_GAMEPAD_TOUCHPAD_DOWN:
          case SDL_EVENT_GAMEPAD_TOUCHPAD_MOTION:
          case SDL_EVENT_GAMEPAD_TOUCHPAD_UP:
            pad_touch(&e.gtouchpad);
            break;
          default: break;
        }
      } while (SDL_PollEvent(&e));
    }
    if (!running) break;
    if (mouse_active()) glide();
    if (SDL_GetTicks() - steam_checked >= STEAM_CHECK_MS) {
      bool was = mouse_active();
      steam_running = find_steam();
      steam_checked = SDL_GetTicks();
      set_mouse_state(was);
    }
    // one state line per changed pad for this batch of events
    for (int i = 0; i < MAX_PADS; i++) {
      Pad *p = &pads[i];
      if (!p->pad || !p->dirty) continue;
      p->dirty = false;
      printf("s %u %x %d %d %d %d %d %d\n", (unsigned)p->id, p->buttons,
             p->axes[SDL_GAMEPAD_AXIS_LEFTX], p->axes[SDL_GAMEPAD_AXIS_LEFTY],
             p->axes[SDL_GAMEPAD_AXIS_RIGHTX], p->axes[SDL_GAMEPAD_AXIS_RIGHTY],
             p->axes[SDL_GAMEPAD_AXIS_LEFT_TRIGGER], p->axes[SDL_GAMEPAD_AXIS_RIGHT_TRIGGER]);
    }
    fflush(stdout);
    // a stick sends hundreds of events a second: gather them into at most ~250 updates a second
    SDL_Delay(4);
  }
  for (int i = 0; i < MAX_PADS; i++) {
    Pad *p = &pads[i];
    if (!p->pad) continue;
    release_mouse(p);
    if (p->hid) SDL_hid_close(p->hid);
    SDL_CloseGamepad(p->pad);
  }
  SDL_Quit();
  return 0;
}
