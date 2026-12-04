// Per-game button remapping for Vault Pad XInput: which of your controller's inputs acts as which Xbox input, or
// as a keyboard key. Pure C, no SDL and no Windows, so remap_test.c checks it without a controller.
//
// A map is a short text Vault passes in the environment when it launches a game (VAULT_PAD_MAP):
//   "r4=b,l4=key:F5,a=b,b=a"
// Each pair is <input>=<output>. Inputs are your controller's buttons by label (a b x y, lb rb lt rt, ls rs,
// view menu guide, up down left right) and the four back paddles (l4 l5 r4 r5). Outputs are an Xbox input by
// the same names (not a paddle: an Xbox pad has none), "none", or "key:<code>" with a key's KeyboardEvent.code
// (KeyF, F5, Escape, ShiftLeft, ArrowUp...). Anything not listed keeps its default: itself, and the paddles
// nothing. Pairs that don't parse are skipped, so a damaged map can't break the controller.

#ifndef VAULT_REMAP_H
#define VAULT_REMAP_H

#include <stdbool.h>
#include <string.h>

enum {
  RM_A, RM_B, RM_X, RM_Y, RM_VIEW, RM_GUIDE, RM_MENU, RM_LS, RM_RS, RM_LB, RM_RB,
  RM_UP, RM_DOWN, RM_LEFT, RM_RIGHT, RM_R4, RM_L4, RM_R5, RM_L5, RM_LT, RM_RT, RM_COUNT
};

static const char *const RM_NAMES[RM_COUNT] = {
  "a", "b", "x", "y", "view", "guide", "menu", "ls", "rs", "lb", "rb",
  "up", "down", "left", "right", "r4", "l4", "r5", "l5", "lt", "rt"
};

/** XInput's button bit for each input (0: the paddles, and the triggers, which are axes) */
static const unsigned short RM_XI_BIT[RM_COUNT] = {
  0x1000, 0x2000, 0x4000, 0x8000, 0x0020, 0x0400, 0x0010, 0x0040, 0x0080, 0x0100, 0x0200,
  0x0001, 0x0002, 0x0004, 0x0008, 0, 0, 0, 0, 0, 0
};

static inline bool rm_is_paddle(int i) { return i >= RM_R4 && i <= RM_L5; }

/** XInput's own threshold: a trigger used as a button counts as pressed past this */
#define RM_TRIGGER_PRESS 30

enum { RM_OUT_NONE, RM_OUT_PAD, RM_OUT_KEY };
typedef struct { unsigned char kind; unsigned char code; } RmOut;   // PAD: an RM_ input; KEY: a virtual-key code
typedef struct { RmOut out[RM_COUNT]; } RmMap;

#define RM_MAX_KEYS 8
typedef struct {
  unsigned short buttons;           // XInput wButtons
  unsigned char lt, rt;             // XInput triggers
  unsigned char keys[RM_MAX_KEYS];  // keys held, as virtual-key codes
  int nkeys;
} RmResult;

// ── keys: KeyboardEvent.code -> Windows virtual-key code (plus whether it's an extended key) ──

typedef struct { const char *code; unsigned char vk; bool ext; } RmKey;
static const RmKey RM_KEYS[] = {
  { "Escape", 0x1B, 0 }, { "Enter", 0x0D, 0 }, { "Space", 0x20, 0 }, { "Tab", 0x09, 0 }, { "Backspace", 0x08, 0 },
  { "ShiftLeft", 0xA0, 0 }, { "ShiftRight", 0xA1, 0 }, { "ControlLeft", 0xA2, 0 }, { "ControlRight", 0xA3, 1 },
  { "AltLeft", 0xA4, 0 }, { "AltRight", 0xA5, 1 }, { "CapsLock", 0x14, 0 },
  { "ArrowUp", 0x26, 1 }, { "ArrowDown", 0x28, 1 }, { "ArrowLeft", 0x25, 1 }, { "ArrowRight", 0x27, 1 },
  { "Insert", 0x2D, 1 }, { "Delete", 0x2E, 1 }, { "Home", 0x24, 1 }, { "End", 0x23, 1 },
  { "PageUp", 0x21, 1 }, { "PageDown", 0x22, 1 },
  { "Minus", 0xBD, 0 }, { "Equal", 0xBB, 0 }, { "BracketLeft", 0xDB, 0 }, { "BracketRight", 0xDD, 0 },
  { "Backslash", 0xDC, 0 }, { "Semicolon", 0xBA, 0 }, { "Quote", 0xDE, 0 }, { "Backquote", 0xC0, 0 },
  { "Comma", 0xBC, 0 }, { "Period", 0xBE, 0 }, { "Slash", 0xBF, 0 },
  { "Numpad0", 0x60, 0 }, { "Numpad1", 0x61, 0 }, { "Numpad2", 0x62, 0 }, { "Numpad3", 0x63, 0 }, { "Numpad4", 0x64, 0 },
  { "Numpad5", 0x65, 0 }, { "Numpad6", 0x66, 0 }, { "Numpad7", 0x67, 0 }, { "Numpad8", 0x68, 0 }, { "Numpad9", 0x69, 0 },
  { "NumpadAdd", 0x6B, 0 }, { "NumpadSubtract", 0x6D, 0 }, { "NumpadMultiply", 0x6A, 0 }, { "NumpadDivide", 0x6F, 1 },
  { "NumpadEnter", 0x0D, 1 }, { "NumpadDecimal", 0x6E, 0 },
};

/** The virtual-key code for a KeyboardEvent.code (KeyA..KeyZ, Digit0..Digit9, F1..F24 and the table above), or 0. */
static inline unsigned char rm_key_vk(const char *code, size_t len) {
  if (len == 4 && !strncmp(code, "Key", 3) && code[3] >= 'A' && code[3] <= 'Z') return (unsigned char)code[3];
  if (len == 6 && !strncmp(code, "Digit", 5) && code[5] >= '0' && code[5] <= '9') return (unsigned char)code[5];
  if ((len == 2 || len == 3) && code[0] == 'F' && code[1] >= '1' && code[1] <= '9') {
    int n = code[1] - '0';
    if (len == 3) { if (code[2] < '0' || code[2] > '9') return 0; n = n * 10 + (code[2] - '0'); }
    if (n >= 1 && n <= 24) return (unsigned char)(0x70 + n - 1);
    return 0;
  }
  for (size_t i = 0; i < sizeof RM_KEYS / sizeof RM_KEYS[0]; i++)
    if (strlen(RM_KEYS[i].code) == len && !strncmp(RM_KEYS[i].code, code, len)) return RM_KEYS[i].vk;
  return 0;
}

/** Whether a virtual-key code needs the extended flag when sent (arrows, Insert/Delete/Home/End...). */
static inline bool rm_key_extended(unsigned char vk) {
  if (vk == 0x0D) return false;   // the main Enter (NumpadEnter shares its code; the main one is the usual pick)
  for (size_t i = 0; i < sizeof RM_KEYS / sizeof RM_KEYS[0]; i++) if (RM_KEYS[i].vk == vk) return RM_KEYS[i].ext;
  return false;
}

// ── maps ──

static inline void rm_default(RmMap *m) {
  for (int i = 0; i < RM_COUNT; i++) {
    m->out[i].kind = rm_is_paddle(i) ? RM_OUT_NONE : RM_OUT_PAD;
    m->out[i].code = (unsigned char)i;
  }
}

static inline int rm_find(const char *s, size_t len) {
  for (int i = 0; i < RM_COUNT; i++) if (strlen(RM_NAMES[i]) == len && !strncmp(RM_NAMES[i], s, len)) return i;
  return -1;
}

/** Reads a map text over the defaults. Returns how many pairs it applied. */
static inline int rm_parse(RmMap *m, const char *text) {
  rm_default(m);
  if (!text) return 0;
  int applied = 0;
  const char *p = text;
  while (*p) {
    const char *end = strchr(p, ',');
    size_t n = end ? (size_t)(end - p) : strlen(p);
    const char *eq = memchr(p, '=', n);
    if (eq) {
      int in = rm_find(p, (size_t)(eq - p));
      const char *o = eq + 1;
      size_t on = n - (size_t)(o - p);
      RmOut out = { RM_OUT_NONE, 0 };
      bool ok = true;
      if (on == 4 && !strncmp(o, "none", 4)) { /* nothing */ }
      else if (on > 4 && !strncmp(o, "key:", 4)) {
        unsigned char vk = rm_key_vk(o + 4, on - 4);
        if (vk) { out.kind = RM_OUT_KEY; out.code = vk; } else ok = false;
      } else {
        int t = rm_find(o, on);
        if (t >= 0 && !rm_is_paddle(t)) { out.kind = RM_OUT_PAD; out.code = (unsigned char)t; } else ok = false;
      }
      if (in >= 0 && ok) { m->out[in] = out; applied++; }
    }
    if (!end) break;
    p = end + 1;
  }
  return applied;
}

/** Whether a map differs from the defaults (if not, the add-on skips it entirely). */
static inline bool rm_is_default(const RmMap *m) {
  RmMap d; rm_default(&d);
  return memcmp(&d, m, sizeof d) == 0;
}

/**
 * Applies a map. held[i]: whether input i is pressed (for the triggers: past RM_TRIGGER_PRESS); lt and rt: the
 * triggers' travel 0..255. A trigger that stays a trigger keeps its travel; a button that becomes a trigger presses
 * it fully. Several inputs on one output combine.
 */
static inline void rm_apply(const RmMap *m, const bool held[RM_COUNT], unsigned char lt, unsigned char rt, RmResult *r) {
  r->buttons = 0; r->lt = 0; r->rt = 0; r->nkeys = 0;
  for (int i = 0; i < RM_COUNT; i++) {
    const RmOut o = m->out[i];
    if (o.kind == RM_OUT_NONE) continue;
    if (o.kind == RM_OUT_PAD) {
      int t = o.code;
      if (t == RM_LT || t == RM_RT) {
        unsigned char v = 0;
        if (i == RM_LT) v = lt;                 // a trigger moved to either trigger keeps its travel
        else if (i == RM_RT) v = rt;
        else if (held[i]) v = 255;
        if (t == RM_LT) { if (v > r->lt) r->lt = v; } else { if (v > r->rt) r->rt = v; }
      } else if (held[i]) r->buttons |= RM_XI_BIT[t];
    } else if (held[i]) {
      bool dup = false;
      for (int k = 0; k < r->nkeys; k++) if (r->keys[k] == o.code) dup = true;
      if (!dup && r->nkeys < RM_MAX_KEYS) r->keys[r->nkeys++] = o.code;
    }
  }
}

#endif
