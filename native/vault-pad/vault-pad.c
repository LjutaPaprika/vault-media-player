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
// Nothing comes in except end of input, which means quit.

#include <SDL3/SDL.h>
#include <stdio.h>
#include <string.h>

#define PROTOCOL 1
#define MAX_PADS 16
/** axis steps (of 32768) a value must move before it counts as a change */
#define JITTER 256

typedef struct {
  SDL_JoystickID id;
  SDL_Gamepad *pad;
  Uint32 buttons;
  Sint16 axes[SDL_GAMEPAD_AXIS_COUNT];
  bool dirty;
} Pad;

static Pad pads[MAX_PADS];
static Uint32 quit_event;

static Pad *find(SDL_JoystickID id) {
  for (int i = 0; i < MAX_PADS; i++) if (pads[i].pad && pads[i].id == id) return &pads[i];
  return NULL;
}

static void add(SDL_JoystickID id) {
  if (find(id)) return;
  for (int i = 0; i < MAX_PADS; i++) {
    if (pads[i].pad) continue;
    SDL_Gamepad *g = SDL_OpenGamepad(id);
    if (!g) return;
    pads[i].id = id;
    pads[i].pad = g;
    pads[i].buttons = 0;
    memset(pads[i].axes, 0, sizeof pads[i].axes);
    pads[i].dirty = true;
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
  SDL_CloseGamepad(p->pad);
  p->pad = NULL;
  printf("del %u\n", (unsigned)id);
}

// End of stdin (Vault closed it, or Vault is gone): quit.
static int SDLCALL watch_stdin(void *unused) {
  (void)unused;
  char buf[64];
  while (fgets(buf, sizeof buf, stdin)) { /* nothing is sent in yet */ }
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
  quit_event = SDL_RegisterEvents(1);
  printf("hello %d %d.%d.%d\n", PROTOCOL, SDL_MAJOR_VERSION, SDL_MINOR_VERSION, SDL_MICRO_VERSION);
  fflush(stdout);
  SDL_DetachThread(SDL_CreateThread(watch_stdin, "stdin", NULL));

  bool running = true;
  SDL_Event e;
  while (running) {
    if (!SDL_WaitEvent(&e)) break;
    do {
      if (e.type == quit_event || e.type == SDL_EVENT_QUIT) { running = false; break; }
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
        default: break;
      }
    } while (SDL_PollEvent(&e));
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
  for (int i = 0; i < MAX_PADS; i++) if (pads[i].pad) SDL_CloseGamepad(pads[i].pad);
  SDL_Quit();
  return 0;
}
