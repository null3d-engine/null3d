// The rain demo's street: a wet road between dark house fronts, with a lamp over the road every ten
// meters. The road is the weather add-on's water over dark asphalt: rain fills puddles where the
// noise dips and rings them where the drops land. The fronts take the same rain as standard wetness.
import { type Quat, quat, type SketchContext } from '@null3d/engine';
import { createWetGround } from '../addons/weather/index';

/** The rotation with no turn, which each mesh below turns on its own axis. */
const NO_TURN: Quat = [0, 0, 0, 1];

/** Builds the street and the rain that falls on it. Call `update` once a frame. */
export function createStreet(ctx: SketchContext): { update(time: number): void } {
	const { scene, geometry, materials: make } = ctx;
	const ground = createWetGround(ctx, {
		color: '#2b3440',
		roughness: 0.35,
		coverage: 0.62,
		softness: 0.05,
		rippleSize: 0.8,
		rippleRate: 0.9,
		rippleStrength: 0.35,
		darken: 0.45,
		rain: 1,
	});
	const road = ground.material;
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 140 }),
		material: road,
		position: [0, 0, -30],
		rotation: quat.setAxisAngle(NO_TURN, [1, 0, 0], -Math.PI / 2),
	});
	// The fronts take the same rain as standard wetness: dark porous paint under a satin film, not the
	// mirror that a puddle's roughness would make.
	const wall = make.standard({ color: '#333c48', roughness: 0.85 });
	ground.wet.apply(wall, { porosity: 0.65, roughness: 0.24 });
	const pane = make.unlit({ color: '#ffce8f' });
	const lamp = make.unlit({ color: '#ffd9a0' });
	for (let side = -1; side <= 1; side += 2) {
		scene.createMesh({
			mesh: geometry.box({ width: 6, height: 18, depth: 60 }),
			material: wall,
			position: [side * 8.5, 9, -26],
		});
		for (let i = 0; i < 12; i++)
			for (let floor = 0; floor < 4; floor++)
				scene.createMesh({
					mesh: geometry.plane({ width: 1.4, height: 1.1 }),
					material: pane,
					position: [side * 5.6, 2.4 + floor * 2.6, 2 - i * 4.2],
					rotation: quat.setAxisAngle(NO_TURN, [0, 1, 0], (side * -Math.PI) / 2),
				});
	}
	for (let i = 0; i < 4; i++) {
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.14 }),
			material: lamp,
			position: [0, 4.6, 3 - i * 10],
		});
		scene.createPointLight({
			position: [0, 4.4, 3 - i * 10],
			intensity: 45,
			range: 14,
			color: '#ffb469',
		});
	}
	return {
		update(time) {
			ground.wet.update(road, time);
		},
	};
}
