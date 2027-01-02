// The paint shop of the drawn menu: a smooth floor, two walls with strip lights, and the car on a
// stand. The car's body is code (lib/car-body.ts), and its paint is the car paint add-on's.
import type { SketchContext } from '@null3d/engine';
import { createCarPaint } from '../addons/car-paint';
import { createCarBody } from '../lib/car-body';

/** Builds the shop with a car of a color. Returns the stand, which may turn, and the car's paint. */
export function createShop(ctx: SketchContext, color: string) {
	const { scene, geometry, materials } = ctx;
	const box = geometry.box();
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.standard({ color: '#3a4048', roughness: 0.3 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	const wall = materials.standard({ color: '#59636f', roughness: 0.7 });
	const strip = materials.standard({
		color: '#000000',
		emissive: '#cfe4ff',
		emissiveIntensity: 4,
	});
	for (const turned of [false, true]) {
		// Each wall lies along x or along z, behind the car as the camera starts.
		const at = (along: number, y: number, off = 0): [number, number, number] =>
			turned ? [-5.5 + off, y, along] : [along, y, -5.5 + off];
		const size = (long: number, y: number, deep: number): [number, number, number] =>
			turned ? [deep, y, long] : [long, y, deep];
		scene.createMesh({ mesh: box, material: wall, position: at(0, 4.5), scale: size(24, 9, 0.3) });
		for (let k = -3; k <= 5; k++)
			scene.createMesh({
				mesh: box,
				material: strip,
				position: at(k * 1.5, 2, 0.2),
				scale: size(0.09, 3.2, 0.06),
			});
		// The strips' light on the wall and the floor.
		for (const along of [-1.5, 3])
			scene.createPointLight({
				position: at(along, 2.2, 1.1),
				color: '#cfe4ff',
				intensity: 9,
				range: 7,
			});
	}
	const stand = scene.createMesh({
		mesh: geometry.cylinder({ radiusTop: 2, radiusBottom: 2.05, height: 0.16, radialSegments: 96 }),
		material: materials.standard({ color: '#2a2f38', roughness: 0.4, metalness: 0.7 }),
		position: [0, 0.08, 0],
		dynamic: true,
		castShadows: true,
		receiveShadows: true,
	});
	const paint = createCarPaint(ctx, {
		color,
		flakes: false,
		seams: { spacing: [0.34, 0], width: 0.0022, shade: 0.85 },
	});
	const metal = (color: string, roughness: number) =>
		materials.standard({ color, metalness: 1, roughness });
	const lamp = (color: string, emissiveIntensity: number) =>
		materials.standard({ color: '#000000', emissive: color, emissiveIntensity });
	createCarBody(ctx, scene.createGroup({ parent: stand, position: [0, 0.08, 0] }), {
		paint,
		trim: metal('#15171b', 0.35),
		glass: materials.standard({ color: '#020304', roughness: 0.05, clearcoat: 1 }),
		headlamp: lamp('#eaf3ff', 6),
		taillamp: lamp('#ff0000', 2),
		rubber: materials.standard({ color: '#101113', roughness: 0.8 }),
		rim: metal('#cfd3da', 0.22),
		dark: metal('#2a2c30', 0.5),
	});
	return { stand, paint };
}
