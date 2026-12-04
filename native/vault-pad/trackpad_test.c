// Checks trackpad.h without a controller. Built and run by scripts/build-vault-pad.mjs before the helper;
// a failure stops the build.

#include <stdio.h>
#include <stdlib.h>
#include "trackpad.h"

static int failures = 0;
#define CHECK(cond, ...) do { if (!(cond)) { failures++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

/** Slides the finger from (x0,y0) to (x1,y1) in n steps of dt ms; returns the summed movement. */
static TpMove stroke(TpMouse *m, double x0, double y0, double x1, double y1, int n, double dt, double *t, double speed) {
  TpMove sum = { 0, 0, 0 };
  tp_mouse_down(m, x0, y0, *t);
  for (int i = 1; i <= n; i++) {
    *t += dt;
    TpMove d = tp_mouse_move(m, x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, *t, speed);
    sum.dx += d.dx; sum.dy += d.dy; sum.ticks += d.ticks;
  }
  return sum;
}

static void test_direction_and_ticks(void) {
  TpMouse m; tp_mouse_reset(&m); double t = 0;
  TpMove s = stroke(&m, 0.3, 0.5, 0.6, 0.5, 30, 4, &t, 1.0);      // right, 0.3 pad widths
  CHECK(s.dx > 0 && s.dy == 0, "rightward stroke moves right only (%d, %d)", s.dx, s.dy);
  tp_mouse_reset(&m); t = 0;
  s = stroke(&m, 0.5, 0.6, 0.5, 0.3, 30, 4, &t, 1.0);             // up the pad
  CHECK(s.dy < 0 && s.dx == 0, "upward stroke moves up (%d, %d)", s.dx, s.dy);
}

static void test_gain(void) {
  // Steam's fit: a constant ~600 counts per pad width at normal speeds; Windows adds any acceleration
  TpMouse m; tp_mouse_reset(&m); double t = 0;
  TpMove mid = stroke(&m, 0.3, 0.5, 0.5, 0.5, 50, 4, &t, 1.0);    // 0.2 widths in 200 ms (1 width/s)
  CHECK(mid.dx >= 112 && mid.dx <= 120, "0.2 pad widths = ~120 counts (%d)", mid.dx);
  tp_mouse_reset(&m); t = 0;
  TpMove fast = stroke(&m, 0.3, 0.5, 0.5, 0.5, 10, 4, &t, 1.0);   // the same in 40 ms
  CHECK(abs(fast.dx - mid.dx) <= 6, "no acceleration of our own: quick = moderate (%d vs %d)", fast.dx, mid.dx);
  tp_mouse_reset(&m); t = 0;
  TpMove dbl = stroke(&m, 0.3, 0.5, 0.5, 0.5, 50, 4, &t, 2.0);
  CHECK(abs(dbl.dx - 2 * mid.dx) <= 2, "speed 2 doubles the movement (%d vs %d)", dbl.dx, mid.dx);
}

static void test_slow_and_still(void) {
  TpMouse m; tp_mouse_reset(&m); double t = 0;
  // a resting thumb wobbles a little: the cursor must not move
  tp_mouse_down(&m, 0.5, 0.5, t);
  int moved = 0;
  for (int i = 0; i < 250; i++) { t += 4; TpMove d = tp_mouse_move(&m, 0.5 + 0.0001 * ((i % 3) - 1), 0.5 + 0.0001 * ((i % 2) * 2 - 1), t, 1.0); moved += abs(d.dx) + abs(d.dy); }
  CHECK(moved == 0, "a resting thumb doesn't move the cursor (%d)", moved);
  // slow, deliberate movement is damped but still moves
  tp_mouse_reset(&m); t = 0;
  TpMove slow = stroke(&m, 0.4, 0.5, 0.43, 0.5, 75, 4, &t, 1.0);  // 0.1 widths/s
  CHECK(slow.dx > 3 && slow.dx < 12, "very slow movement is damped, not frozen (%d of 18)", slow.dx);
  tp_mouse_reset(&m); t = 0;
  TpMove med = stroke(&m, 0.4, 0.5, 0.49, 0.5, 75, 4, &t, 1.0);   // 0.3 widths/s
  CHECK(med.dx >= 50, "0.3 widths/s is barely damped (%d of 54)", med.dx);
}

static void test_ticks(void) {
  TpMouse m; tp_mouse_reset(&m); double t = 0;
  TpMove s = stroke(&m, 0.3, 0.5, 0.6, 0.5, 30, 4, &t, 1.0);      // 0.3 widths in 30 events
  CHECK(s.ticks >= 8 && s.ticks <= 10, "~one tick per 0.03 widths (%d)", s.ticks);
  tp_mouse_reset(&m); t = 0;
  s = stroke(&m, 0.1, 0.5, 0.9, 0.5, 4, 4, &t, 1.0);              // a fast swipe: 4 events
  CHECK(s.ticks <= 4, "never more than one tick per event (%d)", s.ticks);
}

static void test_glide(void) {
  TpMouse m; tp_mouse_reset(&m); double t = 0;
  stroke(&m, 0.2, 0.5, 0.7, 0.5, 8, 4, &t, 1.0);                  // a flick
  tp_mouse_up(&m, t + 4);
  CHECK(m.gliding, "a flick glides");
  int total = 0, steps = 0; TpMove d; double g = t + 4;
  while (tp_mouse_glide(&m, g += 8, &d) && steps < 1000) { total += d.dx; steps++; CHECK(d.dy == 0, "glide keeps direction"); }
  CHECK(total > 20, "the glide carries the cursor on (%d px)", total);
  CHECK(steps < 200, "the glide stops within ~1.6 s (%d steps)", steps);
  tp_mouse_reset(&m); t = 0;
  stroke(&m, 0.3, 0.5, 0.35, 0.5, 50, 10, &t, 1.0);               // slow drag
  tp_mouse_up(&m, t + 10);
  CHECK(!m.gliding, "a slow drag doesn't glide");
  tp_mouse_reset(&m); t = 0;
  stroke(&m, 0.2, 0.5, 0.7, 0.5, 8, 4, &t, 1.0);
  tp_mouse_up(&m, t + 200);                                       // held still, then lifted
  CHECK(!m.gliding, "stopping before lifting doesn't glide");
  tp_mouse_reset(&m); t = 0;
  stroke(&m, 0.2, 0.5, 0.7, 0.5, 8, 4, &t, 1.0);
  tp_mouse_up(&m, t + 4);
  tp_mouse_down(&m, 0.5, 0.5, t + 20);
  CHECK(!m.gliding, "touching again stops the glide");
}

static void test_click_freeze(void) {
  TpMouse m; tp_mouse_reset(&m);
  tp_mouse_down(&m, 0.5, 0.5, 0);
  tp_mouse_click(&m, 10);
  TpMove d = tp_mouse_move(&m, 0.53, 0.5, 30, 1.0);
  CHECK(d.dx == 0 && d.ticks == 0, "a press doesn't nudge the cursor (%d)", d.dx);
  d = tp_mouse_move(&m, 0.58, 0.5, 120, 1.0);
  CHECK(d.dx > 0, "movement resumes after the freeze (%d)", d.dx);
}

/** Circles the finger on the left pad (degrees, clockwise when deg > 0) over steps * 5 ms, then waits 1 s;
 *  returns the notches sent (positive = down) and, through first/last, when they went out. */
static int circle(TpWheel *w, double deg, int steps, double *t, double *first, double *last) {
  int sum = 0; double a0 = -TP_PI / 2;   // start at the top
  *first = -1; *last = -1;
  tp_wheel_down(w);
  for (int i = 0; i <= steps + 200; i++) {
    *t += 5;
    if (i <= steps) {
      double a = a0 + (deg * TP_PI / 180.0) * i / steps;
      tp_wheel_move(w, 0.5 + 0.4 * cos(a), 0.5 + 0.4 * sin(a), *t);
    } else if (i == steps + 1) tp_wheel_up(w);
    int n = tp_wheel_notch(w, *t);
    if (n) { sum += n; if (*first < 0) *first = *t; *last = *t; }
  }
  return sum;
}

static void test_wheel(void) {
  TpWheel w; double t = 0, first, last;
  // a slow arc of 147 degrees, as the user swipes: 7 notches down
  tp_wheel_reset(&w);
  int n = circle(&w, 147, 280, &t, &first, &last);
  CHECK(n == 7, "a 147 degree clockwise arc = 7 notches down (%d)", n);
  // anticlockwise scrolls up
  tp_wheel_reset(&w); t = 0;
  n = circle(&w, -147, 280, &t, &first, &last);
  CHECK(n == -7, "anticlockwise = up (%d)", n);
  // a quick swipe (150 degrees in 75 ms): the same notches, paced ~40 ms apart, running on after the lift
  tp_wheel_reset(&w); t = 0;
  double start = t;
  n = circle(&w, 150, 15, &t, &first, &last);
  CHECK(n == 7, "a quick swipe still gives every notch (%d)", n);
  CHECK(last - first >= 6 * TP_NOTCH_INTERVAL - 5, "notches are paced (%g ms for 7)", last - first);
  CHECK(last - start > 75 + 100, "a quick swipe runs on after the lift (last notch at %g ms)", last - start);
  // turning back cancels what is still owed
  tp_wheel_reset(&w); t = 0;
  tp_wheel_down(&w);
  for (int i = 0; i <= 15; i++) { double a = -TP_PI / 2 + (150 * TP_PI / 180.0) * i / 15; t += 5; tp_wheel_move(&w, 0.5 + 0.4 * cos(a), 0.5 + 0.4 * sin(a), t); }
  for (int i = 1; i <= 3; i++) { double a = -TP_PI / 2 + (150 - 10.0 * i) * TP_PI / 180.0; t += 5; tp_wheel_move(&w, 0.5 + 0.4 * cos(a), 0.5 + 0.4 * sin(a), t); }
  CHECK(!tp_wheel_owes(&w) || w.owed < 0, "reversing drops the notches still owed (%d)", w.owed);
  // the middle of the pad does nothing
  tp_wheel_reset(&w); t = 0; tp_wheel_down(&w);
  for (int i = 0; i < 40; i++) { t += 5; tp_wheel_move(&w, 0.5 + 0.05 * cos(i), 0.5 + 0.05 * sin(i), t); }
  CHECK(!tp_wheel_owes(&w), "the middle is dead (%d)", w.owed);
  // lifting and landing elsewhere doesn't scroll by the jump
  tp_wheel_reset(&w); t = 0; tp_wheel_down(&w);
  tp_wheel_move(&w, 0.9, 0.5, t += 5);
  tp_wheel_up(&w); tp_wheel_down(&w);
  tp_wheel_move(&w, 0.1, 0.5, t += 5);
  CHECK(!tp_wheel_owes(&w), "landing elsewhere doesn't scroll");
  // a long frantic circle is capped
  tp_wheel_reset(&w); t = 0;
  n = circle(&w, 1440, 60, &t, &first, &last);
  CHECK(n <= TP_NOTCH_MAX_OWED + 8, "a frantic circle doesn't scroll on for seconds (%d notches)", n);
}

int main(void) {
  test_direction_and_ticks();
  test_gain();
  test_slow_and_still();
  test_ticks();
  test_glide();
  test_click_freeze();
  test_wheel();
  if (failures) { printf("%d trackpad check(s) failed\n", failures); return 1; }
  printf("trackpad checks passed\n");
  return 0;
}
