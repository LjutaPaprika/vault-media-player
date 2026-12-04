// Checks remap.h without a controller. Built and run by scripts/build-vault-pad.mjs before vault-xinput.dll;
// a failure stops the build.

#include <stdio.h>
#include "remap.h"

static int failures = 0;
#define CHECK(cond, ...) do { if (!(cond)) { failures++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

static RmResult press(const RmMap *m, int a, int b, unsigned char lt, unsigned char rt) {
  bool held[RM_COUNT] = { 0 };
  if (a >= 0) held[a] = true;
  if (b >= 0) held[b] = true;
  if (lt > RM_TRIGGER_PRESS) held[RM_LT] = true;
  if (rt > RM_TRIGGER_PRESS) held[RM_RT] = true;
  RmResult r; rm_apply(m, held, lt, rt, &r);
  return r;
}

static void test_defaults(void) {
  RmMap m; rm_parse(&m, NULL);
  CHECK(rm_is_default(&m), "no map = defaults");
  CHECK(press(&m, RM_A, -1, 0, 0).buttons == 0x1000, "A is A");
  CHECK(press(&m, RM_UP, RM_MENU, 0, 0).buttons == (0x0001 | 0x0010), "up + menu");
  CHECK(press(&m, RM_R4, -1, 0, 0).buttons == 0, "paddles do nothing by default");
  RmResult r = press(&m, -1, -1, 77, 200);
  CHECK(r.lt == 77 && r.rt == 200 && r.buttons == 0, "triggers keep their travel (%u %u)", r.lt, r.rt);
  rm_parse(&m, "");
  CHECK(rm_is_default(&m), "an empty map = defaults");
}

static void test_swaps_and_paddles(void) {
  RmMap m;
  int n = rm_parse(&m, "a=b,b=a,r4=y,l4=lb");
  CHECK(n == 4, "4 pairs applied (%d)", n);
  CHECK(!rm_is_default(&m), "a changed map isn't the default");
  CHECK(press(&m, RM_A, -1, 0, 0).buttons == 0x2000, "A acts as B");
  CHECK(press(&m, RM_B, -1, 0, 0).buttons == 0x1000, "B acts as A");
  CHECK(press(&m, RM_R4, -1, 0, 0).buttons == 0x8000, "R4 acts as Y");
  CHECK(press(&m, RM_L4, RM_Y, 0, 0).buttons == (0x0100 | 0x8000), "L4 = LB, alongside Y");
  CHECK(press(&m, RM_R4, RM_Y, 0, 0).buttons == 0x8000, "two inputs on one output combine");
}

static void test_triggers(void) {
  RmMap m;
  rm_parse(&m, "r5=rt,lt=a,rt=lt");
  RmResult r = press(&m, RM_R5, -1, 0, 0);
  CHECK(r.rt == 255, "a paddle on RT presses it fully (%u)", r.rt);
  r = press(&m, -1, -1, 100, 0);
  CHECK(r.buttons == 0x1000 && r.lt == 0, "LT used as A (%04x, lt %u)", r.buttons, r.lt);
  r = press(&m, -1, -1, 20, 0);
  CHECK(r.buttons == 0, "a light touch on a trigger-as-button doesn't press (%04x)", r.buttons);
  r = press(&m, -1, -1, 0, 140);
  CHECK(r.lt == 140 && r.rt == 0, "RT moved to LT keeps its travel (%u, %u)", r.lt, r.rt);
  r = press(&m, RM_R5, -1, 0, 140);
  CHECK(r.rt == 255 && r.lt == 140, "R5 on RT while RT is on LT (%u, %u)", r.rt, r.lt);
}

static void test_keys_and_none(void) {
  RmMap m;
  int n = rm_parse(&m, "l5=key:F5,r5=key:KeyQ,x=none,y=key:ArrowUp,menu=key:Escape,view=key:Digit1");
  CHECK(n == 6, "6 pairs (%d)", n);
  RmResult r = press(&m, RM_L5, RM_R5, 0, 0);
  CHECK(r.nkeys == 2 && r.buttons == 0, "two keys, no buttons (%d keys, %04x)", r.nkeys, r.buttons);
  CHECK((r.keys[0] == 0x74 && r.keys[1] == 'Q') || (r.keys[0] == 'Q' && r.keys[1] == 0x74), "F5 and Q (%02x %02x)", r.keys[0], r.keys[1]);
  CHECK(press(&m, RM_X, -1, 0, 0).buttons == 0, "X cleared");
  r = press(&m, RM_Y, -1, 0, 0);
  CHECK(r.nkeys == 1 && r.keys[0] == 0x26 && rm_key_extended(0x26), "arrow up is an extended key");
  CHECK(rm_key_vk("F12", 3) == 0x7B && rm_key_vk("F24", 3) == 0x87 && rm_key_vk("F25", 3) == 0, "F keys");
  CHECK(rm_key_vk("Escape", 6) == 0x1B && !rm_key_extended(0x1B), "Escape");
  CHECK(rm_key_vk("Digit1", 6) == '1' && rm_key_vk("KeyZ", 4) == 'Z' && rm_key_vk("Keyz", 4) == 0, "letters and digits");
}

static void test_bad_maps(void) {
  RmMap m;
  int n = rm_parse(&m, "a=r4,zz=a,b=key:Nope,=,,x,y=,lb=rb");
  CHECK(n == 1, "only lb=rb applies (%d)", n);
  CHECK(press(&m, RM_A, -1, 0, 0).buttons == 0x1000, "A unchanged: a paddle is no output");
  CHECK(press(&m, RM_B, -1, 0, 0).buttons == 0x2000, "B unchanged: unknown key");
  CHECK(press(&m, RM_LB, -1, 0, 0).buttons == 0x0200, "LB acts as RB");
  n = rm_parse(&m, "a=b,");
  CHECK(n == 1, "a trailing comma is fine (%d)", n);
}

int main(void) {
  test_defaults();
  test_swaps_and_paddles();
  test_triggers();
  test_keys_and_none();
  test_bad_maps();
  if (failures) { printf("%d remap check(s) failed\n", failures); return 1; }
  printf("remap checks passed\n");
  return 0;
}
