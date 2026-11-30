import test from "node:test";
import assert from "node:assert/strict";
import {
  detectWashroomOccupants,
  getLoungeChillSpots,
  isPointInWashroom,
  WASHROOM_BOUNDS,
} from "../lib/office-engine/washroom-privacy";
import OFFICE_PLAN from "../lib/office-floor-plan.json";

test("detectWashroomOccupants activates privacy when any visible human or agent enters the washroom", () => {
  // Outside doorway (in kitchen/hallway) -> not occupied
  assert.equal(isPointInWashroom(8.5, 10.5), false);
  assert.equal(isPointInWashroom(12, 13), false);

  // Inside washroom interior (x=6, y=14 is the washroom target spot)
  assert.equal(isPointInWashroom(6, 14), true);
  assert.equal(isPointInWashroom(8.5, 12.2), true);

  const empty = detectWashroomOccupants([
    { id: "person:owner", fx: 6 * 16, fy: 19 * 16 },
    { id: "a1", fx: 27 * 16, fy: 12 * 16 },
    { id: "a2", hidden: true, fx: 6 * 16, fy: 14 * 16 },
  ]);
  assert.equal(empty.occupied, false);
  assert.equal(empty.count, 0);

  const occupiedByOwner = detectWashroomOccupants([
    { id: "person:owner", fx: 6 * 16, fy: 14 * 16 },
    { id: "a1", fx: 27 * 16, fy: 12 * 16 },
  ]);
  assert.equal(occupiedByOwner.occupied, true);
  assert.equal(occupiedByOwner.count, 1);
  assert.deepEqual(occupiedByOwner.occupantIds, ["person:owner"]);

  const occupiedByAgent = detectWashroomOccupants([
    { id: "a1", x: 7, y: 13 },
  ]);
  assert.equal(occupiedByAgent.occupied, true);
  assert.deepEqual(occupiedByAgent.occupantIds, ["a1"]);

  // Bounds stay cleanly inside floor plan
  assert.ok(WASHROOM_BOUNDS.x >= 0 && WASHROOM_BOUNDS.x + WASHROOM_BOUNDS.w <= OFFICE_PLAN.cols);
  assert.ok(WASHROOM_BOUNDS.y >= 0 && WASHROOM_BOUNDS.y + WASHROOM_BOUNDS.h <= OFFICE_PLAN.rows);
});

test("getLoungeChillSpots returns distinct lounge coordinates inside the Breakout Lounge area", () => {
  const spots = getLoungeChillSpots();
  assert.equal(spots.length, 4);
  const keys = new Set(spots.map(s => `${s.x},${s.y}`));
  assert.equal(keys.size, 4);
  for (const s of spots) {
    assert.ok(s.x >= 11 && s.x <= 20, `expected lounge x in 11..20, got ${s.x}`);
    assert.ok(s.y >= 18 && s.y <= 23, `expected lounge y in 18..23, got ${s.y}`);
  }
});
