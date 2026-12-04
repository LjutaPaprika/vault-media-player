// Trackpad mouse for Vault Pad: the right pad moves the cursor like a trackball, the left pad is a scroll wheel
// you circle. Pure math, no SDL and no operating system, so trackpad_test.c checks it without a controller.
// Pad positions are SDL's: 0..1 across and down (y down). Times are in milliseconds.

#ifndef VAULT_TRACKPAD_H
#define VAULT_TRACKPAD_H

#include <math.h>
#include <stdbool.h>

#ifndef TP_PI
#define TP_PI 3.14159265358979323846
#endif

// ---- tuning --------------------------------------------------------------------------------------------------
// Fitted to Steam's own trackpad mouse (recorded 2026-12-04 with the user's Steam Controller: finger positions
// and cursor on one clock): Steam sends a constant ~600 mouse counts per pad width and leaves acceleration to
// Windows ("Enhance pointer precision"), damps very slow movement (a resting thumb never moves the cursor), and
// a flick glides on, fading over ~0.1 s. So no acceleration here: the counts go to Windows like Steam's do.
/** mouse counts for one full pad width at speed 1.0 */
#define TP_COUNTS_PER_PAD 600.0
/** finger speeds (pad widths / ms) below TP_DAMP_FULL are damped, down to nothing below TP_DAMP_ZERO */
#define TP_DAMP_ZERO 0.00002
#define TP_DAMP_FULL 0.00028
/** finger speed is smoothed over about this long (ms), so the damping doesn't flicker event to event */
#define TP_SPEED_TAU 20.0
/** after a flick the cursor glides on: start speed must exceed this (counts / ms; ~0.6 pad widths/s) */
#define TP_GLIDE_MIN_START 0.35
/** glide slows with this time constant (ms) and stops below TP_GLIDE_STOP (counts / ms) */
#define TP_GLIDE_TAU 140.0
#define TP_GLIDE_STOP 0.05
/** a stroke older than this (ms) when the finger lifts is a stop, not a flick */
#define TP_FLICK_MAX_AGE 40.0
/** pad travel between two haptic ticks (pad widths) */
#define TP_TICK_STEP 0.03
/** cursor and wheel stay still this long (ms) after a pad click goes down or up, so the press doesn't nudge it */
#define TP_CLICK_FREEZE 70.0

// Fitted to Steam's scroll wheel (recorded 2026-12-04): whole notches only, one per ~21 degrees of circling
// (a thumb's arc-shaped swipe covers 120-160 degrees, so 6-7 notches), sent at most one per ~40 ms; notches still
// owed when the finger lifts keep coming at that pace, which is what makes a quick swipe run on briefly.
#define TP_DEG_PER_NOTCH 21.0
#define TP_NOTCH_INTERVAL 40.0
/** notches owed are capped, so a long frantic circle doesn't scroll on for seconds */
#define TP_NOTCH_MAX_OWED 12
/** the wheel ignores the pad's middle, where the angle jumps around */
#define TP_SCROLL_MIN_RADIUS 0.1

// ---- cursor --------------------------------------------------------------------------------------------------
typedef struct {
  bool down;
  double x, y, t;          // last finger position and time
  double vx, vy;           // recent cursor velocity (pixels / ms), smoothed
  double vt;               // when the velocity was last updated
  double rate;             // smoothed finger speed (pad widths / ms)
  double rx, ry;           // sub-pixel remainders not yet sent
  double travel;           // pad travel since the last haptic tick
  bool gliding;
  double gt;               // glide clock
  double frozen_until;     // click freeze
} TpMouse;

typedef struct { int dx, dy; int ticks; } TpMove;

static inline void tp_mouse_reset(TpMouse *m) {
  m->down = false; m->x = m->y = m->t = 0; m->vx = m->vy = m->vt = 0; m->rate = 0; m->rx = m->ry = 0; m->travel = 0;
  m->gliding = false; m->gt = 0; m->frozen_until = 0;
}

static inline double tp_clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }

/** Whole pixels out of a running sub-pixel total. */
static inline int tp_take(double *r) {
  double w = *r >= 0 ? floor(*r) : ceil(*r);
  *r -= w;
  return (int)w;
}

/** Finger lands: stops any glide. */
static inline void tp_mouse_down(TpMouse *m, double x, double y, double t) {
  m->down = true; m->x = x; m->y = y; m->t = t;
  m->vx = m->vy = 0; m->vt = t; m->rate = 0; m->gliding = false; m->travel = 0;
}

/** Finger moves: the cursor movement to send, and haptic ticks due. speed: 1.0 normal. */
static inline TpMove tp_mouse_move(TpMouse *m, double x, double y, double t, double speed) {
  TpMove out = { 0, 0, 0 };
  if (!m->down) { tp_mouse_down(m, x, y, t); return out; }
  double dx = x - m->x, dy = y - m->y, dt = t - m->t;
  m->x = x; m->y = y; m->t = t;
  if (t < m->frozen_until) return out;
  double dist = sqrt(dx * dx + dy * dy);
  double sdt = dt > 1 ? dt : 1;
  double k = 1 - exp(-sdt / TP_SPEED_TAU);
  m->rate += (dist / sdt - m->rate) * k;
  if (dist <= 0) return out;
  // one tick at most per event, as in the haptics test that felt like Steam
  m->travel += dist;
  if (m->travel >= TP_TICK_STEP) { m->travel = 0; out.ticks = 1; }
  double damp = tp_clamp((m->rate - TP_DAMP_ZERO) / (TP_DAMP_FULL - TP_DAMP_ZERO), 0, 1);
  double px = dx * TP_COUNTS_PER_PAD * speed * damp, py = dy * TP_COUNTS_PER_PAD * speed * damp;
  m->rx += px; m->ry += py;
  out.dx = tp_take(&m->rx); out.dy = tp_take(&m->ry);
  // velocity for the glide: smoothed over the last few events
  m->vx = 0.5 * m->vx + 0.5 * (px / sdt);
  m->vy = 0.5 * m->vy + 0.5 * (py / sdt);
  m->vt = t;
  return out;
}

/** Finger lifts: starts a glide if it was a flick. */
static inline void tp_mouse_up(TpMouse *m, double t) {
  m->down = false;
  double v = sqrt(m->vx * m->vx + m->vy * m->vy);
  m->gliding = v >= TP_GLIDE_MIN_START && (t - m->vt) <= TP_FLICK_MAX_AGE && t >= m->frozen_until;
  m->gt = t;
  if (!m->gliding) { m->vx = m->vy = 0; }
}

/** While gliding: the movement since the last call. Returns false once the glide has stopped. */
static inline bool tp_mouse_glide(TpMouse *m, double t, TpMove *out) {
  out->dx = out->dy = 0; out->ticks = 0;
  if (!m->gliding) return false;
  double dt = t - m->gt;
  if (dt <= 0) return true;
  m->gt = t;
  // distance covered while the velocity decays exponentially over dt
  double k = exp(-dt / TP_GLIDE_TAU);
  double f = TP_GLIDE_TAU * (1 - k);
  m->rx += m->vx * f; m->ry += m->vy * f;
  m->vx *= k; m->vy *= k;
  out->dx = tp_take(&m->rx); out->dy = tp_take(&m->ry);
  if (sqrt(m->vx * m->vx + m->vy * m->vy) < TP_GLIDE_STOP) { m->gliding = false; m->vx = m->vy = 0; }
  return true;
}

/** A pad click went down or up: hold the cursor still briefly and cancel any glide. */
static inline void tp_mouse_click(TpMouse *m, double t) {
  m->frozen_until = t + TP_CLICK_FREEZE; m->gliding = false;
}

// ---- scroll wheel --------------------------------------------------------------------------------------------
typedef struct {
  bool down, has_angle;
  double angle;            // last angle (radians), when has_angle
  double deg;              // circling not yet turned into notches (degrees, clockwise positive)
  int owed;                // notches owed (positive = down)
  double last_notch;       // when the last notch went out
  double frozen_until;
} TpWheel;

static inline void tp_wheel_reset(TpWheel *w) {
  w->down = false; w->has_angle = false; w->angle = 0; w->deg = 0; w->owed = 0; w->last_notch = -1e9; w->frozen_until = 0;
}

static inline void tp_wheel_down(TpWheel *w) { w->down = true; w->has_angle = false; }
static inline void tp_wheel_up(TpWheel *w) { w->down = false; w->has_angle = false; w->deg = 0; }
static inline void tp_wheel_click(TpWheel *w, double t) { w->frozen_until = t + TP_CLICK_FREEZE; w->has_angle = false; }

/** Finger at (x, y): adds to the notches owed. Circling clockwise scrolls down. */
static inline void tp_wheel_move(TpWheel *w, double x, double y, double t) {
  if (!w->down) tp_wheel_down(w);
  double cx = x - 0.5, cy = y - 0.5;
  if (t < w->frozen_until || sqrt(cx * cx + cy * cy) < TP_SCROLL_MIN_RADIUS) { w->has_angle = false; return; }
  double a = atan2(cy, cx);                    // y down: clockwise on the pad = increasing angle
  if (!w->has_angle) { w->angle = a; w->has_angle = true; return; }
  double d = a - w->angle;
  while (d > TP_PI) d -= 2 * TP_PI;
  while (d < -TP_PI) d += 2 * TP_PI;
  w->angle = a;
  double deg = d * 180.0 / TP_PI;
  // turning back cancels what's still owed the other way, as a real wheel would
  if ((deg > 0 && w->owed < 0) || (deg < 0 && w->owed > 0)) w->owed = 0;
  w->deg += deg;
  while (w->deg >= TP_DEG_PER_NOTCH - 1e-9) { w->deg -= TP_DEG_PER_NOTCH; w->owed++; }
  while (w->deg <= -TP_DEG_PER_NOTCH + 1e-9) { w->deg += TP_DEG_PER_NOTCH; w->owed--; }
  if (w->owed > TP_NOTCH_MAX_OWED) w->owed = TP_NOTCH_MAX_OWED;
  if (w->owed < -TP_NOTCH_MAX_OWED) w->owed = -TP_NOTCH_MAX_OWED;
}

/** The notch due now, if any: +1 down, -1 up, 0 none. Call on every pad event and while notches are owed. */
static inline int tp_wheel_notch(TpWheel *w, double t) {
  if (!w->owed || t - w->last_notch < TP_NOTCH_INTERVAL) return 0;
  w->last_notch = t;
  int n = w->owed > 0 ? 1 : -1;
  w->owed -= n;
  return n;
}

static inline bool tp_wheel_owes(const TpWheel *w) { return w->owed != 0; }

#endif
