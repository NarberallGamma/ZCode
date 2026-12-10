import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent } from "@mbears/opentui-core";
import { transcriptScrollForKey } from "../src/app-keyboard-helpers.js";

function key(name: string, overrides: Partial<KeyEvent> = {}): KeyEvent {
  return {
    ctrl: false,
    meta: false,
    name,
    raw: name,
    shift: false,
    ...overrides,
  } as KeyEvent;
}

test("page and home keys scroll the unfocused transcript by the ScrollBox steps", () => {
  assert.deepEqual(transcriptScrollForKey(key("pageup")), { delta: -0.5, unit: "viewport" });
  assert.deepEqual(transcriptScrollForKey(key("pagedown")), { delta: 0.5, unit: "viewport" });
  assert.deepEqual(transcriptScrollForKey(key("home")), { delta: -1, unit: "content" });
  assert.deepEqual(transcriptScrollForKey(key("end")), { delta: 1, unit: "content" });
});

test("arrows and modified page keys stay with the composer", () => {
  assert.equal(transcriptScrollForKey(key("up")), undefined);
  assert.equal(transcriptScrollForKey(key("down")), undefined);
  assert.equal(transcriptScrollForKey(key("pageup", { shift: true })), undefined);
  assert.equal(transcriptScrollForKey(key("pagedown", { ctrl: true })), undefined);
  assert.equal(transcriptScrollForKey(key("pageup", { eventType: "release" })), undefined);
});
