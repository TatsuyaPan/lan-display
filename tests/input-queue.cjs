const { test } = require("node:test");
const assert = require("node:assert/strict");
const { appendInput } = require("../electron/input-queue.cjs");

test("host input queue coalesces move bursts and retains semantic event order", () => {
  const queue = [];
  const push = (type, parameters, coalesceKey) =>
    appendInput(queue, {
      command: "Input.dispatchMouseEvent",
      parameters: { type, ...parameters },
      coalesceKey,
    });

  push("mousePressed", { x: 0, y: 0 });
  for (let index = 0; index < 5000; index += 1) {
    push("mouseMoved", { x: index, y: index / 2 }, "pointer-move:viewer-a");
  }
  push("keyDown", { key: "A" });
  push("keyUp", { key: "A" });
  push("mouseReleased", { x: 5000, y: 2500 });

  assert.deepEqual(
    queue.map((item) => item.parameters.type),
    ["mousePressed", "mouseMoved", "keyDown", "keyUp", "mouseReleased"],
  );
  assert.deepEqual(queue[1].parameters, {
    type: "mouseMoved",
    x: 4999,
    y: 2499.5,
  });
});

test("host queue keeps separate pointers and semantic boundaries distinct", () => {
  const queue = [];
  const make = (peer, type, x) =>
    appendInput(queue, {
      parameters: { type, x },
      coalesceKey: type === "mouseMoved" ? `pointer-move:${peer}` : undefined,
    });
  make("a", "mouseMoved", 1);
  make("b", "mouseMoved", 2);
  make("a", "mouseMoved", 3);
  make("a", "mousePressed", 4);
  make("a", "mouseMoved", 5);
  assert.deepEqual(
    queue.map((item) => item.parameters),
    [
      { type: "mouseMoved", x: 1 },
      { type: "mouseMoved", x: 2 },
      { type: "mouseMoved", x: 3 },
      { type: "mousePressed", x: 4 },
      { type: "mouseMoved", x: 5 },
    ],
  );
});

test("host queue keeps same-peer moves from different content generations", () => {
  const queue = [];
  const firstTarget = {};
  const secondTarget = {};
  const addMove = (target, generation, x) =>
    appendInput(queue, {
      target,
      generation,
      coalesceKey: "pointer-move:viewer-a",
      parameters: { type: "mouseMoved", x },
    });

  addMove(firstTarget, 1, 10);
  addMove(firstTarget, 2, 20);
  addMove(secondTarget, 2, 30);

  assert.deepEqual(
    queue.map((item) => ({
      target: item.target,
      generation: item.generation,
      x: item.parameters.x,
    })),
    [
      { target: firstTarget, generation: 1, x: 10 },
      { target: firstTarget, generation: 2, x: 20 },
      { target: secondTarget, generation: 2, x: 30 },
    ],
  );
});

test("large move queues preserve each final move before key and button events", () => {
  const queue = [];
  for (let index = 0; index < 300; index += 1) {
    appendInput(queue, {
      coalesceKey: "pointer-move:viewer-a",
      parameters: { type: "mouseMoved", x: index },
    });
    appendInput(queue, {
      parameters: { type: "keyDown", key: "A", index },
    });
    appendInput(queue, {
      parameters: { type: "mousePressed", button: "left", index },
    });
  }

  assert.equal(queue.length, 900);
  for (let index = 0; index < 300; index += 1) {
    assert.deepEqual(queue[index * 3].parameters, {
      type: "mouseMoved",
      x: index,
    });
    assert.equal(queue[index * 3 + 1].parameters.index, index);
    assert.equal(queue[index * 3 + 2].parameters.index, index);
  }
});
