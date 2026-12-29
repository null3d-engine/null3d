// The hero shadow demo's car: the shared body from ../lib/car-body.ts in orange paint, with its wheels
// and where they touch the ground. The nose looks along the root's +x, and the tires stand on y = 0.
import type { Group, Mesh, SketchContext } from '@null3d/engine';
import { createCarPaint } from '../addons/car-paint';
import { AXLES, createCarBody, WHEEL_RADIUS } from '../lib/car-body';

/** Where each tire touches the ground: along the car, and to its side, in meters. */
export const TIRES = [
	[AXLES[0], 0.645],
	[AXLES[0], -0.645],
	[AXLES[1], 0.645],
	[AXLES[1], -0.645],
] as const;

/** A car that the demo drives. */
export interface HeroCar {
	/** The group that carries the car. Move and turn it to drive. */
	readonly root: Group;
	/** The painted body, whose bounds hold the whole car, for the light's hero shadow. */
	readonly hero: Mesh;
	/** Turns the wheels by the way driven, in meters. */
	roll(way: number): void;
}

/** Builds the car at the origin. */
export function createCar(ctx: SketchContext): HeroCar {
	const { scene, materials } = ctx;
	const root = scene.createGroup({ position: [0, 0, 0] });
	const lamp = (color: string, emissiveIntensity: number) =>
		materials.standard({ color: '#000000', emissive: color, emissiveIntensity });
	const { painted, wheels } = createCarBody(ctx, root, {
		paint: createCarPaint(ctx, {
			color: '#a8380f',
			metalness: 0.5,
			roughness: 0.36,
			flakes: { cells: [120, 210], tilt: 0.2, angle: 0.3, max: 10 },
			seams: { spacing: [0.34, 0], width: 0.0022, shade: 0.85 },
			clearcoat: 0.8,
			clearcoatRoughness: 0.08,
		}),
		trim: materials.standard({ color: '#17181a', roughness: 0.55 }),
		glass: materials.standard({ color: '#020304', roughness: 0.05, clearcoat: 1 }),
		headlamp: lamp('#eaf3ff', 3),
		taillamp: lamp('#ff0000', 1.5),
		rubber: materials.standard({ color: '#15151a', roughness: 0.9 }),
		rim: materials.standard({ color: '#b9bcc2', metalness: 1, roughness: 0.3 }),
		dark: materials.standard({ color: '#2a2c30', metalness: 1, roughness: 0.5 }),
	});
	// A light names an object that carries bounds, so the body's sphere widens to hold the whole car.
	painted.setBounds([0, 0.6, 0], 2);
	return {
		root,
		hero: painted,
		roll(way) {
			for (let k = 0; k < wheels.length; k++) {
				const wheel = wheels[k];
				wheel?.spin.setRotationEuler(0, (-wheel.outward * way) / WHEEL_RADIUS, 0);
			}
		},
	};
}
