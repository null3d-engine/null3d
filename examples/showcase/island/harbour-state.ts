// The harbour's state grid box and the moored boats that push it. The box covers the basin around
// the quay and moles with room that keeps every moored boat outside the grid's border fade at the
// lightest preset, so its wake and foam reach the surface at full strength.

/** The harbour's state grid box, in meters. */
export const HARBOUR_STATE_BOX = {
	origin: [-250, 256] as [number, number],
	size: [330, 167] as [number, number],
} as const;
/** The foam that a moored boat's push feeds the harbour grid, above the surface's foam threshold. */
export const HARBOUR_BOAT_FOAM = 0.85;
/** The radius that a moored boat's push reaches, in meters: its hull and the water just around it. */
export const HARBOUR_BOAT_RADIUS = 5;

/** The moored boats that lie in the harbour's grid box. */
export function harbourBoatMoorings(
	moorings: readonly (readonly [number, number, number])[],
): (readonly [number, number, number])[] {
	const [ox, oz] = HARBOUR_STATE_BOX.origin;
	const [sx, sz] = HARBOUR_STATE_BOX.size;
	return moorings.filter(([x, z]) => x > ox && x < ox + sx && z > oz && z < oz + sz);
}
