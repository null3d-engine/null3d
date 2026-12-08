// The tea light's scripted loop passes through the jade knot and beside the soap egg without its
// light entering either. The light casts shadows, and a point light inside a closed mesh that casts
// them lights nothing outside it: the room goes dark in the frame the light crosses the surface and
// lights again in the frame it leaves. The test samples the loop and fails when the light comes
// nearer the knot's tube or the egg than the clearance, or when the loop no longer passes through
// the knot.
import { expect, test } from 'bun:test';
import { mat4, vec3 } from '@null3d/engine';
import { EGG, KNOT, knotArrays, TEA_LIGHT_HEIGHT, teaLightPath } from './candles';

/** The seconds between two samples of the loop. */
const STEP = 1 / 120;
/** The loop's length in seconds. */
const LOOP = 8 * Math.PI;
/**
 * How far the light keeps from either surface, in meters. A point light's shadow views clip what
 * lies nearer than a thousandth of its range, 3 mm for the tea light, so a wall that close would
 * vanish from its shadows.
 */
const CLEARANCE = 0.004;
/** How close to the knot's center the loop passes, in meters, so that it goes through the knot. */
const THROUGH = 0.02;

/** The points of the knot's tube's center line, in world space. */
function knotCenterLine(): Float32Array {
	const { positions, normals } = knotArrays();
	const world = mat4.compose(mat4.create(), KNOT.position, KNOT.rotation, [1, 1, 1]);
	const out = new Float32Array(positions.length);
	const point = vec3.create();
	for (let i = 0; i < positions.length; i += 3) {
		vec3.set(
			point,
			(positions[i] as number) - (normals[i] as number) * KNOT.tube,
			(positions[i + 1] as number) - (normals[i + 1] as number) * KNOT.tube,
			(positions[i + 2] as number) - (normals[i + 2] as number) * KNOT.tube,
		);
		vec3.transformMat4(point, point, world);
		out.set(point, i);
	}
	return out;
}

test("the tea light's loop threads the jade knot and passes the soap egg without its light entering either", () => {
	const line = knotCenterLine();
	const [kx, ky, kz] = KNOT.position;
	const [ex, ey, ez] = EGG.position;
	const at = vec3.create();
	let knotGap = Number.POSITIVE_INFINITY;
	let eggGap = Number.POSITIVE_INFINITY;
	let nearest = Number.POSITIVE_INFINITY;
	for (let t = 0; t < LOOP; t += STEP) {
		teaLightPath(t, at);
		const [x, , z] = at as unknown as [number, number, number];
		const y = TEA_LIGHT_HEIGHT;
		const center = Math.hypot(x - kx, y - ky, z - kz);
		nearest = Math.min(nearest, center);
		if (center < 0.15)
			for (let i = 0; i < line.length; i += 3) {
				const gap =
					Math.hypot(
						x - (line[i] as number),
						y - (line[i + 1] as number),
						z - (line[i + 2] as number),
					) - KNOT.tube;
				knotGap = Math.min(knotGap, gap);
			}
		// The egg's distance in its own unstretched space, scaled by its smallest radius: never more
		// than the true distance.
		const r = EGG.radius;
		const scaled = Math.hypot((x - ex) / r, (y - ey) / (r * EGG.stretch), (z - ez) / r);
		eggGap = Math.min(eggGap, (scaled - 1) * r);
	}
	expect(knotGap).toBeGreaterThan(CLEARANCE);
	expect(eggGap).toBeGreaterThan(CLEARANCE);
	expect(nearest).toBeLessThan(THROUGH);
});
