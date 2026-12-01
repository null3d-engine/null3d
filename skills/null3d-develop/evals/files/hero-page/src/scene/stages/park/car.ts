// The car paint exhibit: a coupe on a turntable, painted with the engine's car-paint example
// add-on: a metallic base under a clear coat, with flakes that glint where the light is and panel
// seams. The coupe is the engine examples' car made in code, at twice life size so the paint reads
// from the stop's camera. Two spot lights light it after dusk.
import type { SpotLight } from '@null3d/engine';
import { createCarPaint } from '../../addons/car-paint/index.ts';
import { createCarBody } from './car-body.ts';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { AT, facing, lawnHeight } from './layout.ts';

/** The car's scale, and the turntable's radius and speed in radians a second. */
const SCALE = 2;
const TABLE_R = 5.2;
const SPIN = 0.3;

export async function build({ sc }: ExhibitEnv): Promise<Exhibit> {
	const { scene, geometry, materials } = sc.ctx;
	const [x, z] = AT.car;
	const y = lawnHeight(x, z);
	const root = scene.createGroup({ name: 'park-car', position: [x, y, z] });
	scene.createMesh({
		mesh: geometry.cylinder({ radiusTop: TABLE_R, radiusBottom: TABLE_R * 1.03, height: 0.45, radialSegments: 64 }),
		material: materials.standard({ color: '#24222c', roughness: 0.35, metalness: 0.8 }),
		parent: root,
		position: [0, 0.22, 0],
		castShadows: true,
		receiveShadows: true,
	});
	const table = scene.createGroup({ parent: root, position: [0, 0.45, 0], dynamic: true });
	const car = scene.createGroup({ parent: table, scale: [SCALE, SCALE, SCALE] });
	const paint = createCarPaint(sc.ctx, {
		color: '#8f0a1a',
		metalness: 0.65,
		roughness: 0.25,
		flakes: { cells: [120, 210], tilt: 0.25, angle: 0.38, max: 10 },
		seams: { spacing: [0.34, 0], width: 0.0022, shade: 0.85 },
		clearcoat: 1,
		clearcoatRoughness: 0.04,
	});
	const lamp = (color: string, emissiveIntensity: number) => materials.standard({ color: '#000000', emissive: color, emissiveIntensity });
	createCarBody(sc.ctx, car, {
		paint,
		trim: materials.standard({ color: '#0b0c0f', metalness: 0.5, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.03 }),
		glass: materials.standard({ color: '#141a22', metalness: 0.3, roughness: 0.04 }),
		headlamp: lamp('#eaf3ff', 6),
		taillamp: lamp('#ff2a20', 5),
		rubber: materials.standard({ color: '#151516', roughness: 0.85 }),
		rim: materials.standard({ color: '#cfd3da', metalness: 1, roughness: 0.22 }),
		dark: materials.standard({ color: '#1b1c20', metalness: 0.4, roughness: 0.6 }),
	});

	// Two spot lights on the camera's side of the turntable, which light the car after dusk.
	const toCamera = facing(AT.car);
	const spots: SpotLight[] = [-0.7, 0.7].map((turn) => {
		const a = toCamera + turn;
		return scene.createSpotLight({
			parent: root,
			position: [Math.sin(a) * 11, 10, Math.cos(a) * 11],
			direction: [-Math.sin(a) * 11, -8.5, -Math.cos(a) * 11],
			angle: 0.42,
			penumbra: 0.6,
			range: 30,
			color: '#f4f0ff',
			intensity: 0,
		});
	});
	root.setVisible(false);

	let angle = 0;
	let lit = -1;
	let shown = false;
	return {
		setShown(on) {
			shown = on;
			root.setVisible(on);
		},
		update(frame, near) {
			if (!near || !shown) return;
			angle += SPIN * frame.dt;
			table.setRotationEuler(0, angle, 0);
			const night = 1 - frame.day;
			if (Math.abs(night - lit) > 0.01) {
				lit = night;
				for (const spot of spots) spot.setIntensity(night * 900);
			}
		},
	};
}
