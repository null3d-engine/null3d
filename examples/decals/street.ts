// The street that the decals demo marks: an asphalt road between two pavements and two rows of
// houses with doors, dark shop windows under glowing signs, framed windows and ledges, with warm
// street lamps. The road, the pavements and the walls wear scanned surfaces. The road and the
// pavements are one group, which the demo's clicks land on.
import { type Group, type Material, math, type SketchContext, type Vec3 } from '@null3d/engine';
import { loadTownScans, scanSurface } from '../lib/scans';

/** The road's half width, the street's length, and the pavements' width and height. */
export const ROAD = 4;
export const LENGTH = 60;
export const PAVEMENT = 3;
export const KERB = 0.15;
/** Where the lamps stand, along the street and on alternate sides. */
export const LAMPS: readonly Vec3[] = [-18, -6, 6, 18].map(
	(z, k): Vec3 => [(k % 2 ? 1 : -1) * (ROAD + 0.6), 3.2, z],
);

/** The paint of the house fronts, one after another along a row, as linear colors. */
const PLASTER = [
	[0.52, 0.36, 0.22],
	[0.44, 0.24, 0.16],
	[0.5, 0.45, 0.36],
	[0.34, 0.36, 0.33],
	[0.55, 0.41, 0.2],
] as const;

/** The frame of a shop window: its head, sill, sides, two mullions and a transom, as rows of the
 * height, the offset along the street, the bar's height and its width. */
const SHOP_FRAME: readonly [number, number, number, number][] = [
	[2.12, 0, 0.08, 3.18],
	[0.6, 0, 0.1, 3.18],
	[1.35, -1.55, 1.6, 0.08],
	[1.35, 1.55, 1.6, 0.08],
	[1.35, -0.52, 1.6, 0.05],
	[1.35, 0.52, 1.6, 0.05],
	[1.82, 0, 0.05, 3.1],
];

/** A house front that the demo marks. */
export interface House {
	/** -1 for the houses on the street's left side, 1 for the right. */
	side: number;
	/** The x of the front's wall. */
	face: number;
	/** The middle of the front along the street. */
	z: number;
	height: number;
	/** The heights of the middles of the upper windows, one for each floor. */
	floors: number[];
}

/**
 * Builds the street: its group of road and pavements, the houses and the lamps. Returns the group
 * that clicks land on, and the house fronts.
 */
export async function buildStreet(ctx: SketchContext): Promise<{ ground: Group; houses: House[] }> {
	const { scene, geometry, materials } = ctx;
	const scans = await loadTownScans(ctx);
	math.seed(7);
	const ground = scene.createGroup();
	const flat: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
	scene.createMesh({
		mesh: geometry.plane({ width: ROAD * 2, height: LENGTH }),
		material: scanSurface(ctx, scans, 'asphalt', {
			color: [0.085, 0.083, 0.08],
			relief: 1.4,
			drift: 0.7,
			roughness: 1,
			vertexColors: false,
		}),
		rotation: flat,
		parent: ground,
		receiveShadows: true,
	});
	// The land that the street runs out into, a hand under the road.
	scene.createMesh({
		mesh: geometry.plane({ width: 900, height: 900 }),
		material: scanSurface(ctx, scans, 'soil', {
			color: [0.16, 0.13, 0.075],
			drift: 0.7,
			vertexColors: false,
		}),
		position: [0, -0.04, 0],
		rotation: flat,
		receiveShadows: true,
	});
	// The houses' fronts: boxes in batches, one per material, each row placed and sized.
	const fronts = new Map<Material, number[]>();
	const add = (material: Material, position: Vec3, size: Vec3) => {
		const rows = fronts.get(material) ?? [];
		fronts.set(material, rows);
		rows.push(...position, ...size);
	};
	const stone = scanSurface(ctx, scans, 'plaster', {
		color: [0.5, 0.44, 0.35],
		drift: 0.5,
		vertexColors: false,
	});
	const door = scanSurface(ctx, scans, 'paint', {
		color: [0.05, 0.075, 0.07],
		vertexColors: false,
	});
	// Dark glass that mirrors the sky, some panes with a dim room behind them.
	const glass = { color: '#0b0e13', roughness: 0.05, envIntensity: 0.5 } as const;
	const dark = materials.standard(glass);
	const lit = materials.standard({ ...glass, emissive: '#ffb066', emissiveIntensity: 0.25 });
	const shop = materials.standard({
		...glass,
		envIntensity: 0.35,
		emissive: '#ffb070',
		emissiveIntensity: 0.03,
	});
	const frame = materials.standard({ color: '#2b2722', roughness: 0.5 });
	const trim = materials.standard({ color: '#ece6da', roughness: 0.6 });
	const houses: House[] = [];
	const signs = ['#ff5a3c', '#3cc8ff', '#ffd23c', '#7dff8a'].map((glow) =>
		materials.standard({ color: '#101010', emissive: glow, emissiveIntensity: 1.3 }),
	);
	for (const side of [-1, 1]) {
		scene.createMesh({
			mesh: geometry.box({ width: PAVEMENT, height: KERB, depth: LENGTH }),
			material: scanSurface(ctx, scans, 'flags', {
				color: [0.27, 0.24, 0.205],
				relief: 1.4,
				drift: 0.5,
				vertexColors: false,
			}),
			position: [side * (ROAD + PAVEMENT / 2), KERB / 2, 0],
			parent: ground,
			receiveShadows: true,
			castShadows: true,
		});
		// A row of houses behind each pavement, each its own height and color, with a door, a lit
		// shop window under a glowing sign, framed windows above, and ledges between the floors.
		const face = side * (ROAD + PAVEMENT);
		/** The x of a part `depth` thick that stands out from the house front toward the road. */
		const out = (depth: number) => face - (side * depth) / 2;
		for (let z = -LENGTH / 2 + 4, k = 0; z < LENGTH / 2; z += 8, k++) {
			const height = math.randFloat(6, 12);
			const tint = math.randFloat(0.75, 1.1);
			const paint = PLASTER[(k * 2 + (side > 0 ? 1 : 0)) % PLASTER.length] ?? PLASTER[0];
			scene.createMesh({
				mesh: geometry.box({ width: 4, height, depth: 7.6 }),
				material: scanSurface(ctx, scans, 'plaster', {
					color: paint.map((c) => c * tint) as [number, number, number],
					relief: 1.3,
					drift: 0.55,
					foot: { color: [0.1, 0.085, 0.065], climb: 1.1, base: KERB },
					vertexColors: false,
				}),
				position: [side * (ROAD + PAVEMENT + 2), height / 2, z],
				castShadows: true,
				receiveShadows: true,
			});
			add(stone, [out(0.1), 1.15, z - 2.6], [0.1, 2.3, 1.3]);
			add(door, [out(0.14), 1.05, z - 2.6], [0.14, 2.1, 1]);
			add(stone, [out(0.1), 1.35, z + 0.9], [0.1, 1.9, 3.4]);
			add(shop, [out(0.12), 1.35, z + 0.9], [0.12, 1.6, 3.1]);
			for (const [y, dz, tall, wide] of SHOP_FRAME)
				add(frame, [out(0.18), y, z + 0.9 + dz], [0.18, tall, wide]);
			add(
				signs[(k + (side > 0 ? 1 : 3)) % signs.length] as Material,
				[out(0.3), 2.8, z + 0.9],
				[0.3, 0.5, 3.2],
			);
			add(stone, [out(0.3), 3.4, z], [0.3, 0.18, 7.6]);
			const floors: number[] = [];
			houses.push({ side, face, z, height, floors });
			for (let y = 4.7; y < height - 0.9; y += 2.6) {
				floors.push(y);
				for (const dz of [-2.4, 0, 2.4]) {
					add(stone, [out(0.1), y, z + dz], [0.1, 1.55, 1.2]);
					add(math.randFloat(0, 1) < 0.3 ? lit : dark, [out(0.12), y, z + dz], [0.12, 1.3, 0.95]);
					add(trim, [out(0.16), y, z + dz], [0.16, 1.3, 0.05]);
					add(trim, [out(0.16), y + 0.25, z + dz], [0.16, 0.05, 0.95]);
					add(stone, [out(0.26), y - 0.82, z + dz], [0.26, 0.1, 1.4]);
				}
				if (y + 1.4 < height - 0.4) add(stone, [out(0.2), y + 1.4, z], [0.2, 0.12, 7.6]);
			}
			add(stone, [out(0.4), height - 0.15, z], [0.4, 0.3, 7.8]);
		}
	}
	const unit = geometry.box();
	for (const [material, rows] of fronts) {
		const count = rows.length / 6;
		const batch = scene.createInstances(unit, count, {
			material,
			castShadows: true,
			receiveShadows: true,
		});
		for (let i = 0; i < count; i++) {
			batch.positions.set(rows.slice(i * 6, i * 6 + 3), i * 3);
			batch.scales.set(rows.slice(i * 6 + 3, i * 6 + 6), i * 3);
		}
	}
	// Lamp posts with warm lights, which glint in the puddles and throw the posts' soft shadows.
	const post = materials.standard({ color: '#2a2c30', metalness: 0.8, roughness: 0.4 });
	const bulb = materials.standard({ color: '#000000', emissive: '#ffcf8a', emissiveIntensity: 6 });
	for (const [x, y, z] of LAMPS) {
		scene.createMesh({
			mesh: geometry.cylinder({ radiusTop: 0.06, radiusBottom: 0.09, height: y }),
			material: post,
			position: [x, y / 2, z],
			castShadows: true,
		});
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.22 }),
			material: bulb,
			position: [x, y, z],
		});
		// Each lamp is a globe across some 20 cm, so its shadows take soft edges that widen with the
		// gap to the caster. High's atlas gives tiles to the two lamps that look largest, Ultra's to
		// all four, and Low and Medium draw no point light shadows.
		scene.createPointLight({
			position: [x, y - 0.3, z],
			color: '#ffc27a',
			intensity: 14,
			range: 12,
			castShadows: true,
			shadow: { angularSize: 0.07 },
		});
	}
	return { ground, houses };
}
