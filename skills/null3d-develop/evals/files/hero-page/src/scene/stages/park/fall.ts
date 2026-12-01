// The water exhibit: a waterfall from @null3d/water that drops from the rock ledge into the pond.
// The pond itself is a lake shape of the page's one water, which the city's stage makes with the
// river, so the pond shows the add-on's caustics, its shore fade and its mirror. The fall's spray and
// mist ride the meadow's wind. The fall draws on a layer of its own, so the label hides it by taking
// that layer from the camera, with no rebuild.
import { createWaterfall } from '@null3d/water';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { AT, FALL_DIR, LIP_LEVEL, WATER_LEVEL } from './layout.ts';

/** The layer the fall and its spray draw on. */
export const FALL_LAYER = 1 << 12;
/** The mist's light by day and at night, as linear colors. */
const DAY_LIGHT = [0.95, 0.97, 1] as const;
const NIGHT_LIGHT = [0.06, 0.07, 0.11] as const;

export async function build({ sc, air }: ExhibitEnv): Promise<Exhibit> {
	const { camera } = sc;
	const wind = air()?.field;
	const fall = await createWaterfall(sc.ctx, {
		lip: [AT.fall[0], AT.fall[1]],
		direction: [FALL_DIR[0], FALL_DIR[1]],
		halfWidth: 2.6,
		level: LIP_LEVEL,
		speed: 1.4,
		drop: LIP_LEVEL - WATER_LEVEL,
		spread: 0.25,
		apron: 1.6,
		mist: 0.5,
		layers: FALL_LAYER,
		...(wind && { wind }),
	});
	const light: [number, number, number] = [0, 0, 0];
	let day = -1;
	let shown = false;
	const setLayer = (on: boolean) => {
		const mask = camera.getLayers();
		camera.setLayers(on ? mask | FALL_LAYER : mask & ~FALL_LAYER);
	};
	setLayer(false);
	return {
		setShown(on) {
			shown = on;
			setLayer(on);
		},
		lateUpdate(frame, near) {
			if (!near || !shown) return;
			if (Math.abs(frame.day - day) > 0.01) {
				day = frame.day;
				for (let a = 0; a < 3; a++) light[a] = NIGHT_LIGHT[a]! + (DAY_LIGHT[a]! - NIGHT_LIGHT[a]!) * day;
				fall.setLight(light);
			}
			fall.update();
		},
	};
}
