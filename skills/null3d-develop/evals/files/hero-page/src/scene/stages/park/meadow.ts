// The wind and grass exhibit: one field of air from @null3d/wind, a meadow of @null3d/grass whose
// blades bend in it, and the park's pines, whose material reads the same field at each tree's root
// so their crowns lean and settle with the gusts. Gusts roll across the meadow from upwind every
// few seconds. The fire's smoke and the waterfall's mist ride the same air once they load.
import { createGrass } from '@null3d/grass';
import { createWind } from '@null3d/wind';
import { mulberry32 } from '../../../lib/util.ts';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { AT, bare, COUNTS, lawnHeight, MEADOW, PARK } from './layout.ts';
import { PINE_ERRORS, pineArrays } from './pine.ts';
import { createSway } from './sway.ts';

/** The distance out to which plants and blades sway: the whole park, seen from the stop. */
const SWAY_DISTANCE = 420;
/** The breeze's speed in meters a second, and its heading in radians, across the stop's view. */
const BREEZE = 5.5;
const HEADING = 0.25;
/** Seconds between two gusts that roll over the meadow. */
const GUST_EVERY = 3.5;
/** The meadow's square: its middle and side. */
/** How much taller than lawn grass the meadow's tufts grow, so the meadow reads from the stop. */
const TALL = 2.6;
/** The most pines any preset draws: each preset draws a prefix. */
const MOST = COUNTS.ultra.pines;

/** Where the pines stand: a belt behind the meadow and down the park's east side, seeded. */
function plantPines(): Float32Array {
	const random = mulberry32(77);
	const out = new Float32Array(MOST * 4);
	// The first pine stands where the exhibit's label hangs.
	out.set([AT.meadowLabel[0], lawnHeight(AT.meadowLabel[0], AT.meadowLabel[1]) - 0.2, AT.meadowLabel[1], 17], 0);
	let k = 1;
	let tries = 0;
	while (k < MOST && tries++ < 5000) {
		const back = random() < 0.6;
		const x = back ? 60 + random() * 96 : 128 + random() * 28;
		const z = back ? 690 + random() * 26 : 590 + random() * 100;
		if (x > PARK.x1 - 3 || z > PARK.z1 - 3 || bare(x, z)) continue;
		let clear = true;
		for (let j = 0; j < k; j++) if ((out[j * 4]! - x) ** 2 + (out[j * 4 + 2]! - z) ** 2 < 49) clear = false;
		if (!clear) continue;
		out.set([x, lawnHeight(x, z) - 0.2, z, 10 + random() * 8], k * 4);
		k++;
	}
	return out;
}

export async function build({ sc, counts }: ExhibitEnv): Promise<Exhibit> {
	const { ctx, camera } = sc;
	const { scene, geometry } = ctx;
	const wind = createWind(ctx, { camera, box: 384 });
	wind.setBase(BREEZE, HEADING);

	// The pines: one batch of a pine 1 high with its coarser levels, in the material that sways.
	const sway = createSway(ctx, { wind, swayDistance: SWAY_DISTANCE });
	const needles = sway.material({ sway: 0.012, stiffness: 2.2, rustle: 0.0015, perSize: true, roughness: 0.9 });
	const pine = geometry.fromArrays(pineArrays(0));
	pine.setLevels(PINE_ERRORS.map((error, k) => ({ mesh: geometry.fromArrays(pineArrays(k + 1)), error })));
	const pines = scene.createInstances(pine, MOST, { material: needles, castShadows: true, receiveShadows: true });
	const spots = plantPines();
	for (let k = 0; k < MOST; k++) {
		const [x, y, z, h] = [spots[k * 4]!, spots[k * 4 + 1]!, spots[k * 4 + 2]!, spots[k * 4 + 3]!];
		pines.positions.set([x, y, z], k * 3);
		const turn = k * 2.39996;
		pines.rotations.set([0, Math.sin(turn / 2), 0, Math.cos(turn / 2)], k * 4);
		pines.scales.set([h, h, h], k * 3);
	}
	pines.markDirty(0, MOST);
	// The pines sway past the shadow's far cascades, so they sway in their own bounds.
	pines.setBoundingRadius(1.2);

	// The meadow. The batch path draws on both GPU paths, and a batch hides by drawing no rows.
	const grass = await createGrass(ctx, {
		height: lawnHeight,
		area: MEADOW,
		count: counts.grass,
		seed: 11,
		blades: counts.blades,
		where: (x, z) => !bare(x, z),
		color: '#8ea83c',
		wind: wind.field,
		camera,
		swayDistance: SWAY_DISTANCE,
		compute: false,
	});
	// The add-on grows lawn-high tufts; the meadow's rows grow them taller, which the batch path's
	// rows allow.
	for (const batch of grass.batches) {
		const scales = batch.scales;
		for (let i = 0; i < scales.length; i++) scales[i] = scales[i]! * TALL;
		batch.markDirty();
		// Seen from the stop, the blades' own shadows are too fine to show, so they cast none.
		batch.setCastShadows(false);
	}

	let shown = false;
	let near = false;
	let still = false;
	let pineCount = counts.pines;
	// The grass draws while the exhibit shows and the park is near; the pines stand while the park
	// is near, so the toggle stills them rather than taking them away.
	const apply = () => {
		if (shown && near) grass.fit(ctx.quality.preset);
		else for (const batch of grass.batches) batch.setActiveCount(0);
		pines.setActiveCount(near ? pineCount : 0);
	};
	apply();
	let nextGust = 0;
	const gustAt: [number, number] = [0, 0];
	return {
		air: { field: wind.field },
		setShown(on) {
			shown = on;
			wind.setBase(on && !still ? BREEZE : 0, HEADING);
			apply();
		},
		setCounts(next) {
			pineCount = next.pines;
			apply();
		},
		update(frame, isNear) {
			if (isNear !== near) {
				near = isNear;
				apply();
			}
			if (!near) return;
			// Under reduced motion the air rests, so the grass and the pines stand still.
			if (frame.reducedMotion !== still) {
				still = frame.reducedMotion;
				wind.setBase(shown && !still ? BREEZE : 0, HEADING);
			}
			// A gust starts upwind of the meadow and rolls across it with the breeze.
			if (shown && !still && frame.t >= nextGust) {
				nextGust = frame.t + GUST_EVERY;
				gustAt[0] = MEADOW.x - Math.cos(HEADING) * 50;
				gustAt[1] = MEADOW.z - Math.sin(HEADING) * 50;
				wind.gust(gustAt, 7);
			}
			wind.update();
			sway.update();
			grass.setWindLayer(wind.field);
		},
	};
}
