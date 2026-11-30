/**
 * Pure floor-region helpers for Washroom automatic privacy curtain and Breakout Lounge spots.
 */

export const WASHROOM_BOUNDS = {
  x: 2,
  y: 12,
  w: 8,
  h: 4,
} as const;

export type FloorActorCoord = {
  id: string;
  hidden?: boolean;
  fx?: number;
  fy?: number;
  x?: number;
  y?: number;
};

/**
 * Returns true once an actor steps across the north washroom doorway (y >= 11.75)
 * inside the tiled restroom interior (x = 2..9, y = 12..15).
 */
export function isPointInWashroom(tx: number, ty: number): boolean {
  return tx >= 1.85 && tx <= 9.85 && ty >= 11.75 && ty <= 16.05;
}

/**
 * Inspect live floor actors (both Human Owner, human teammates, and AI agents)
 * to determine whether anyone is currently inside the Washroom.
 */
export function detectWashroomOccupants(actors: readonly FloorActorCoord[]): {
  occupied: boolean;
  count: number;
  occupantIds: string[];
} {
  const occupantIds: string[] = [];
  for (const a of actors) {
    if (a.hidden) continue;
    const tx = typeof a.fx === "number" ? a.fx / 16 : (typeof a.x === "number" ? a.x : -1);
    const ty = typeof a.fy === "number" ? a.fy / 16 : (typeof a.y === "number" ? a.y : -1);
    if (isPointInWashroom(tx, ty)) {
      occupantIds.push(a.id);
    }
  }
  return {
    occupied: occupantIds.length > 0,
    count: occupantIds.length,
    occupantIds,
  };
}

export type LoungeChillSpot = {
  x: number;
  y: number;
  face: "up" | "down";
  label: string;
};

/** Distinct walkable seating/chill tiles inside the Breakout Lounge conversation zone. */
export function getLoungeChillSpots(): LoungeChillSpot[] {
  return [
    { x: 17, y: 21, face: "up", label: "Rehat sebentar di sofa lounge 🛋️" },
    { x: 15, y: 21, face: "up", label: "Cek Studio Insights di TV 📺" },
    { x: 17, y: 19, face: "down", label: "Brainstorm ide santai 💡" },
    { x: 19, y: 20, face: "up", label: "Dengerin vinyl & recharge 🎵" },
  ];
}
