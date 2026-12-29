// The places that a roof keeps dry. A scene lists its roofs as flat rectangles, each with the height
// of its top, and everything below a roof is dry down to the ground. The four roofs nearest the
// camera go to the shader, since the rain falls only near the camera, so a city of roofs costs a
// pixel no more than four do. The shader compares each roof's edges with the pixel's own place, so
// the dry ground has a sharp edge at any size.

/** A roof that keeps the rain off what is under it: a rectangle along the world's x and z axes. */
export interface Roof {
	/** The middle of the roof, in meters. */
	x: number;
	z: number;
	/** Its size along x and along z, in meters. */
	width: number;
	depth: number;
	/** The height of its top, in meters. Rain still falls above it. */
	top: number;
}

/** The roofs that the shader takes: each of its vectors has a place for one. */
const NEAREST = 4;

/** Four numbers, one for each of the nearest roofs. */
type Four = [number, number, number, number];

/** The nearest roofs, as a material's uniforms. */
export interface DryPlaces {
	/** The roofs' edges along x and along z, and the heights of their tops, in meters. */
	readonly uniforms: {
		readonly west: Four;
		readonly east: Four;
		readonly north: Four;
		readonly south: Four;
		readonly tops: Four;
	};
	/** Picks the roofs nearest `eye`. True when that changed the uniforms. It allocates nothing. */
	follow(eye: ArrayLike<number>): boolean;
}

/** The top of a place without a roof: below every drop, so no drop is under it. */
const NO_ROOF = -1e9;

/** Keeps the four roofs nearest the camera in the uniforms of a material. */
export function createDryPlaces(roofs: readonly Roof[]): DryPlaces {
	const zeros = (): Four => [0, 0, 0, 0];
	const [west, east, north, south] = [zeros(), zeros(), zeros(), zeros()];
	const tops: Four = [NO_ROOF, NO_ROOF, NO_ROOF, NO_ROOF];
	const picked = new Int32Array(NEAREST).fill(-1);
	const nearest = new Int32Array(NEAREST);
	const distances = new Float64Array(NEAREST);
	return {
		uniforms: { west, east, north, south, tops },
		follow(eye) {
			distances.fill(Number.POSITIVE_INFINITY);
			nearest.fill(-1);
			for (let index = 0; index < roofs.length; index++) {
				const roof = roofs[index] as Roof;
				const x = Math.max(Math.abs((eye[0] as number) - roof.x) - roof.width / 2, 0);
				const z = Math.max(Math.abs((eye[2] as number) - roof.z) - roof.depth / 2, 0);
				const distance = x * x + z * z;
				let place = NEAREST;
				while (place > 0 && distance < (distances[place - 1] as number)) place--;
				if (place === NEAREST) continue;
				distances.copyWithin(place + 1, place, NEAREST - 1);
				nearest.copyWithin(place + 1, place, NEAREST - 1);
				distances[place] = distance;
				nearest[place] = index;
			}
			let changed = false;
			for (let k = 0; k < NEAREST; k++) {
				const index = nearest[k] as number;
				if (index === picked[k]) continue;
				picked[k] = index;
				changed = true;
				const roof = roofs[index] as Roof;
				west[k] = roof.x - roof.width / 2;
				east[k] = roof.x + roof.width / 2;
				north[k] = roof.z - roof.depth / 2;
				south[k] = roof.z + roof.depth / 2;
				tops[k] = roof.top;
			}
			return changed;
		},
	};
}
