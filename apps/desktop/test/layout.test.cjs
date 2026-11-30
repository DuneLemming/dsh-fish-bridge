const test = require('node:test');
const assert = require('node:assert/strict');
const { fitBounds, placeChat, placeReader, buildChatShape, buildPetShape } = require('../src/layout.cjs');

function assertInside(bounds, area) {
  assert.ok(bounds.x >= area.x && bounds.y >= area.y);
  assert.ok(bounds.x + bounds.width <= area.x + area.width);
  assert.ok(bounds.y + bounds.height <= area.y + area.height);
}

function containsPoint(shape, x, y) {
  return shape.some(rectangle => x >= rectangle.x && x < rectangle.x + rectangle.width &&
    y >= rectangle.y && y < rectangle.y + rectangle.height);
}

test('compact chat uses the approved head anchor and sits closer and grows upward to 500 pixels', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const pet = { x: 1760, y: 850, width: 136, height: 166 };
  const placement = placeChat(pet, area);
  assert.deepEqual(placement, { bounds: { x: 1428, y: 398, width: 384, height: 500 }, anchor: 'upper-left' });
  assert.equal(placement.bounds.y + placement.bounds.height, pet.y + 48);
  assert.equal(placeChat({ ...pet, x: 0 }, area).anchor, 'upper-right');
  assert.equal(placeChat({ ...pet, y: 0 }, area).anchor, 'lower-left');
  assert.equal(placeChat({ ...pet, x: 0, y: 0 }, area).anchor, 'lower-right');
  assert.equal(placement.bounds.x + placement.bounds.width, pet.x + 52);
  assert.equal(placeChat({ ...pet, x: 0 }, area).bounds.x, pet.width - 52);
  assert.equal(placeChat({ ...pet, y: 0 }, area).bounds.y, pet.height - 32);
});

test('negative monitors and small work areas remain on screen; clamped tails are hidden', () => {
  for (const area of [{ x: -1440, y: -200, width: 1440, height: 860 },
    { x: 20, y: 30, width: 320, height: 420 }]) {
    for (const pet of [{ x: -5000, y: -800, width: 136, height: 166 },
      { x: 5000, y: 1800, width: 136, height: 166 }]) {
      assertInside(fitBounds(pet, area), area);
      const placement = placeChat(pet, area);
      assertInside(placement.bounds, area);
      assert.equal(placement.anchor, 'side');
      assertInside(placeReader(pet, area), area);
    }
  }
});

test('native chat shape contains body and tail but excludes rectangular transparent margins', () => {
  const bounds = { width: 384, height: 500 };
  for (const anchor of ['upper-left', 'upper-right', 'lower-left', 'lower-right', 'side']) {
    const shape = buildChatShape(bounds, anchor);
    assert.ok(containsPoint(shape, 192, 50));
    assert.ok(containsPoint(shape, 345, 370));
    assert.equal(containsPoint(shape, 0, 0), false);
    assert.equal(containsPoint(shape, 383, 499), false);
    assert.equal(containsPoint(shape, 12, 12), false);
    if (anchor.startsWith('upper') || anchor === 'side') {
      assert.equal(containsPoint(shape, 343, 486), anchor === 'upper-left');
      assert.equal(containsPoint(shape, 33, 486), anchor === 'upper-right');
    } else {
      assert.equal(containsPoint(shape, 343, 8), anchor === 'lower-left');
      assert.equal(containsPoint(shape, 33, 8), anchor === 'lower-right');
    }
    for (const rectangle of shape) assertInside(rectangle, { x: 0, y: 0, ...bounds });
  }
});

test('fully covered pet has no remaining geometry and requires hiding rather than setShape([])', () => {
  const pet = { x: 0, y: 850, width: 136, height: 166 };
  const chat = { x: -50, y: 800, width: 384, height: 420 };
  assert.deepEqual(buildPetShape(pet, chat, buildChatShape(chat, 'upper-right')), []);
});

test('pet native hit regions never overlap chat and restore full extent outside its visible shape', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  for (const point of [{ x: 1760, y: 850 }, { x: 0, y: 850 }, { x: 1760, y: 0 }, { x: 0, y: 0 }]) {
    const pet = { ...point, width: 136, height: 166 };
    const placement = placeChat(pet, area);
    const chat = buildChatShape(placement.bounds, placement.anchor);
    const shape = buildPetShape(pet, placement.bounds, chat);
    for (let y = 0; y < pet.height; y += 1) {
      for (let x = 0; x < pet.width; x += 1) {
        const covered = containsPoint(chat, pet.x + x - placement.bounds.x, pet.y + y - placement.bounds.y);
        assert.equal(containsPoint(shape, x, y), !covered);
      }
    }
    assert.ok(containsPoint(shape, 68, 80));
  }
});
