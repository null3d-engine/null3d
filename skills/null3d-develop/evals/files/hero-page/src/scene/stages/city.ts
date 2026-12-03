// The city stop, and the city that every other stop sees from afar: the ground and its suburbs,
// every tower of the layout with a room behind each window, the spire, the river with its bridges,
// and four searchlights on the crown's rim.
//
// The towers are two instance batches and the suburbs' houses two more, so tens of thousands of
// buildings cost a handful of draws, which the GPU culls row by row. The facades add-on draws a room
// behind every window, and the rooms light one by one as the hour turns from the golden hour to
// night. The river is the water add-on's: waves that the current carries, caustics on its bed and a
// reflection of the city. Each searchlight is a glowing cone that sweeps the sky. A pulse of light
// rolls across the city every few seconds at its stop, and a tap on the city sends a warm one from
// where it lands.
import type { InstanceBatch, Material, Mesh, RaycastHit } from '@null3d/engine';
import { createWater } from '@null3d/water';
import { clamp, mulberry32, smooth } from '../../lib/util.ts';
import { createFacade, type PulseSlot } from '../addons/facades/index.ts';
import type { Frame, Stage, StageContext } from '../stage.ts';
import { STOP } from '../stops.ts';
import {
	CELL,
	CITY_HALF,
	CROWN_H,
	CROWN_R,
	CROWN_R_TOP,
	FLARE_Y,
	FLOOR,
	generateSpire,
	HCELL,
	heightGrid,
	HN,
	N,
	POND,
	RIVER_HALF,
	riverZ,
	SPIRE_C,
	SPIRE_H,
	STREET,
	TOWER_R,
} from '../world.ts';
import { BEAM_WGSL, GROUND_WGSL, LAMP_WGSL, SPIRE_WGSL } from './city-shaders.ts';
import {
	CHANNEL_DEPTH,
	channelArrays,
	circleShore,
	gableArrays,
	groundArrays,
	HOUSE_STRIDE,
	houseRows,
	riverMiddle,
} from './city-build.ts';

/** The height of the water's surface, which the river and the park's pond share. */
const WATER_LEVEL = -0.4;

/** What each preset draws: the suburbs' reach and fill, the spire's detail and the river's mesh. */
const DETAIL = {
	low: { reach: 2200, share: 0.5, spire: [70, 48], riverStep: 8, houseShadows: false, roofUnits: false, reflectionEvery: 4 },
	medium: { reach: 3000, share: 0.65, spire: [100, 64], riverStep: 5, houseShadows: false, roofUnits: true, reflectionEvery: 3 },
	high: { reach: 3600, share: 0.85, spire: [140, 96], riverStep: 3, houseShadows: true, roofUnits: true, reflectionEvery: 2 },
	ultra: { reach: 4000, share: 1, spire: [180, 128], riverStep: 2, houseShadows: true, roofUnits: true, reflectionEvery: 1 },
} as const;
/** What the light scene draws: fewer suburbs, and less detail in the spire and the river. */
const LITE_DETAIL = {
	reach: 1400,
	share: 0.3,
	spire: [48, 32],
	riverStep: 14,
	houseShadows: false,
	roofUnits: false,
	reflectionEvery: 8,
} as const;

/** Where the rooms fade to the wall's average light: windows of a few pixels glow evenly. */
const FAR = { fade: 0.3, full: 0.75 } as const;
/** The searchlights' colours, in turn round the crown. */
const BEAM_COLOURS = ['#b9aeff', '#ffd9a0', '#b9aeff', '#ffd9a0'] as const;
/** A searchlight's cone's half angle, and how far its beam reaches. */
const BEAM = { angle: 0.1, length: 800 } as const;
/** The seconds between two of the city's own pulses while the visitor rests on its stop. */
const PULSE_EVERY = 6;
/** Writes one row of a batch: its place and its size. */
function place(batch: InstanceBatch, row: number, x: number, y: number, z: number, sx: number, sy: number, sz: number) {
	batch.positions.set([x, y, z], row * 3);
	batch.scales.set([sx, sy, sz], row * 3);
}

/** The roof colours of the suburbs' houses: terracotta, slate and brown, as linear RGB. */
const ROOF_COLOURS = [
	[0.2, 0.085, 0.06],
	[0.06, 0.065, 0.075],
	[0.12, 0.1, 0.085],
] as const;

export async function createCity(sc: StageContext): Promise<Stage> {
	const { scene, geometry, materials, textures, quality, time } = sc.ctx;
	const detail = sc.lite ? LITE_DETAIL : DETAIL[quality.preset];
	const layout = await sc.layout();
	const rand = mulberry32(0xc17e);
	// Everything builds hidden, and shows once its pipelines are built: meshes by their visibility,
	// batches by their count of rows.
	const hidden: Mesh[] = [];
	const batches: InstanceBatch[] = [];
	/** Uploads a batch's rows and hides it until the stage shows. */
	const finish = (batch: InstanceBatch) => {
		batch.markDirty(0, batch.count);
		batch.setActiveCount(0);
		batches.push(batch);
	};
	const box = geometry.box();

	// ---- The towers ------------------------------------------------------------------------------
	// Two looks: the city's towers, with tall windows and deep rooms, and the street district's
	// narrow buildings, with shop fronts at street level.
	const towers = createFacade(sc.ctx, {
		color: '#ffffff',
		window: { width: 1.8, height: 2.1, spacing: 1.1, floorHeight: 3.8, frame: 0.12, sill: 4.2 },
		room: { depth: 2.8, light: 2.6, litShare: 0.1, flicker: 0.35 },
		far: FAR,
	});
	const shops = createFacade(sc.ctx, {
		color: '#f4ece2',
		window: { width: 1.6, height: 1.7, spacing: 1.2, floorHeight: 3.6, frame: 0.12, sill: 4.5 },
		room: { depth: 2.4, light: 2.4, litShare: 0.1, flicker: 0.45 },
		shops: { height: 4.5 },
		far: FAR,
	});
	const b = layout.buildings;
	const placeBlocks = (batch: InstanceBatch, from: number, to: number) => {
		const values = batch.values as Float32Array;
		for (let i = from; i < to; i++) {
			const k = i - from;
			place(batch, k, b[i * 6], b[i * 6 + 4] / 2, b[i * 6 + 1], b[i * 6 + 2], b[i * 6 + 4], b[i * 6 + 3]);
			values[k * 4] = b[i * 6 + 5];
		}
		finish(batch);
	};
	const blockOptions = (material: Material) => ({ material, values: true, castShadows: true, receiveShadows: true });
	placeBlocks(scene.createInstances(box, layout.streetStart, blockOptions(towers.material)), 0, layout.streetStart);
	placeBlocks(scene.createInstances(box, layout.count - layout.streetStart, blockOptions(shops.material)), layout.streetStart, layout.count);

	// Plant on the roofs: a few boxes on each tower, and a mast with a red light on the tallest.
	const plant: number[] = [];
	const masts: number[] = [];
	for (let i = 0; i < layout.streetStart; i++) {
		const [x, z, w, d, h, seed] = [b[i * 6], b[i * 6 + 1], b[i * 6 + 2], b[i * 6 + 3], b[i * 6 + 4], b[i * 6 + 5]];
		if (detail.roofUnits && h > 14) {
			const units = 1 + Math.floor(rand() * 3);
			for (let u = 0; u < units; u++) {
				const uw = 2 + rand() * Math.min(7, w * 0.3);
				const ud = 2 + rand() * Math.min(7, d * 0.3);
				const uh = 1.4 + rand() * 3;
				plant.push(x + (rand() - 0.5) * (w - uw - 2), h + uh / 2, z + (rand() - 0.5) * (d - ud - 2), uw, uh, ud);
			}
		}
		if (h > 90) masts.push(x, z, h, 6 + ((seed * 17) % 14), seed);
	}
	if (plant.length > 0) {
		const count = plant.length / 6;
		const units = scene.createInstances(box, count, {
			material: materials.standard({ color: '#55565c', roughness: 0.7, metalness: 0.3 }),
			castShadows: true,
			receiveShadows: true,
		});
		for (let k = 0; k < count; k++) {
			place(units, k, plant[k * 6], plant[k * 6 + 1], plant[k * 6 + 2], plant[k * 6 + 3], plant[k * 6 + 4], plant[k * 6 + 5]);
		}
		finish(units);
	}
	const lampMaterial = materials.shader({ wgsl: LAMP_WGSL, uniforms: { night: 1 }, contactShadows: false });
	const mastCount = masts.length / 5;
	const mastBatch = scene.createInstances(box, mastCount, {
		material: materials.standard({ color: '#2a2a30', roughness: 0.6, metalness: 0.6 }),
	});

	// ---- The bridges, and their lamps --------------------------------------------------------------
	const bridgeCount = N + 1;
	const bridges = scene.createInstances(box, bridgeCount, {
		material: materials.standard({ color: '#8a8580', roughness: 0.75, metalness: 0.05 }),
		castShadows: true,
		receiveShadows: true,
	});
	const bridgeLampsPerSide = 4;
	const lampCount = mastCount + bridgeCount * bridgeLampsPerSide * 2;
	const lamps = scene.createInstances(geometry.sphere({ radius: 0.5, widthSegments: 8, heightSegments: 6 }), lampCount, {
		material: lampMaterial,
		values: true,
		colors: true,
	});
	{
		const values = lamps.values as Float32Array;
		const colors = lamps.colors as Float32Array;
		for (let k = 0; k < mastCount; k++) {
			const [x, z, h, mast, seed] = [masts[k * 5], masts[k * 5 + 1], masts[k * 5 + 2], masts[k * 5 + 3], masts[k * 5 + 4]];
			place(mastBatch, k, x, h + mast / 2, z, 0.6, mast, 0.6);
			place(lamps, k, x, h + mast + 0.4, z, 1.4, 1.4, 1.4);
			values.set([seed, 1, 0, 0], k * 4);
			colors.set([1, 0.06, 0.03, 1], k * 4);
		}
		let row = mastCount;
		for (let k = 0; k < bridgeCount; k++) {
			const x = -CITY_HALF + k * CELL;
			const z = riverZ(x);
			const deck = RIVER_HALF * 2 + 8;
			place(bridges, k, x, -0.8, z, 12, 1.6, deck);
			for (const side of [-1, 1]) {
				for (let l = 0; l < bridgeLampsPerSide; l++) {
					const along = ((l + 0.5) / bridgeLampsPerSide - 0.5) * deck;
					place(lamps, row, x + side * 5.6, 2.2, z + along, 0.7, 0.7, 0.7);
					values.set([0, 0, 0, 0], row * 4);
					colors.set([1, 0.62, 0.3, 1], row * 4);
					row++;
				}
			}
		}
	}
	for (const batch of [mastBatch, lamps, bridges]) finish(batch);

	// ---- The suburbs -------------------------------------------------------------------------------
	// Houses on the lots beyond the city, with a gable roof each. One batch draws the walls and one
	// the roofs, whatever the count.
	const houses = createFacade(sc.ctx, {
		kind: 'seed',
		color: '#d8cfc0',
		window: { width: 1.2, height: 1.3, spacing: 1.8, floorHeight: 3, frame: 0.1, sill: 0.8 },
		room: { depth: 2.4, light: 2.2, litShare: 0.1, flicker: 0.5 },
		far: FAR,
	});
	const rows = houseRows(detail.reach, detail.share);
	const houseCount = rows.length / HOUSE_STRIDE;
	const houseBatch = scene.createInstances(box, houseCount, {
		material: houses.material,
		values: true,
		castShadows: detail.houseShadows,
	});
	const roofBatch = scene.createInstances(geometry.fromArrays(gableArrays()), houseCount, {
		material: materials.standard({ color: '#ffffff', roughness: 0.8 }),
		colors: true,
		castShadows: detail.houseShadows,
	});
	{
		const values = houseBatch.values as Float32Array;
		const colors = roofBatch.colors as Float32Array;
		const turn = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
		for (let k = 0; k < houseCount; k++) {
			const o = k * HOUSE_STRIDE;
			const [x, z, w, d, h, quarter, roof, seed] = [rows[o], rows[o + 1], rows[o + 2], rows[o + 3], rows[o + 4], rows[o + 5], rows[o + 6], rows[o + 7]];
			place(houseBatch, k, x, h / 2, z, w, h, d);
			values[k * 4] = seed;
			// A tall block has a flat roof, which the facade's roof deck draws, and no gable.
			const pitch = h > 12 ? 0 : 2.2 + seed * 1.6;
			// The roof's ridge runs along its own x, so a quarter turn swaps its width and depth.
			const [across, deep] = quarter ? [d, w] : [w, d];
			place(roofBatch, k, x, h, z, across * 1.08, pitch, deep * 1.08);
			if (quarter) roofBatch.rotations.set(turn, k * 4);
			const c = ROOF_COLOURS[Math.min(2, Math.floor(roof * 3))];
			const shade = 0.75 + seed * 0.5;
			colors.set([c[0] * shade, c[1] * shade, c[2] * shade, 1], k * 4);
		}
	}
	for (const batch of [houseBatch, roofBatch]) finish(batch);

	// ---- The ground and the river's channel -------------------------------------------------------
	const cellData = new Uint8Array(N * N * 4);
	for (let k = 0; k < N * N; k++) cellData[k * 4] = layout.cells[k];
	const cells = textures.fromData({ width: N, height: N, data: cellData, colorSpace: 'linear', filter: 'nearest' });
	const groundMaterial = materials.shader({
		wgsl: GROUND_WGSL,
		textures: { cells },
		uniforms: {
			night: 0,
			pulse: 0,
			waveSpeed: 210,
			waveStart: -1e6,
			waveX: 0,
			waveZ: 0,
			tapStart: -1e6,
			tapX: 0,
			tapZ: 0,
			reach: detail.reach,
		},
		contactShadows: false,
	});
	const ground = groundArrays();
	const groundMeshes: Mesh[] = [
		scene.createMesh({ name: 'ground', mesh: geometry.fromArrays(ground.near), material: groundMaterial, receiveShadows: true }),
		scene.createMesh({ name: 'ground-far', mesh: geometry.fromArrays(ground.far), material: groundMaterial }),
	];
	const channel = scene.createMesh({
		name: 'channel',
		mesh: geometry.fromArrays(channelArrays()),
		material: materials.standard({ color: '#3a3833', roughness: 0.92 }),
	});
	for (const mesh of [...groundMeshes, channel]) {
		mesh.setVisible(false);
		hidden.push(mesh);
	}

	// ---- The river and the park's pond: the page's one water ------------------------------------
	const water = createWater(sc.ctx, {
		shapes: [
			{ kind: 'river', middle: riverMiddle(), halfWidth: RIVER_HALF, depth: CHANNEL_DEPTH + WATER_LEVEL, speed: 0.7, mesh: { step: detail.riverStep, across: 12 } },
			{ kind: 'lake', shore: circleShore(POND.centre, POND.radius), depth: POND.depth },
		],
		level: WATER_LEVEL,
		waveAmplitude: 0.6,
		reflectionEvery: { [quality.preset]: detail.reflectionEvery },
		material: { attenuationColor: '#6f968a', attenuationDistance: 7 },
	});

	// ---- The spire ---------------------------------------------------------------------------------
	const [along, around] = detail.spire;
	const spireData = await sc.cached(`spire:${along}x${around}:v2`, async () => {
		const d = await generateSpire(along, around, SPIRE_H);
		return packSpire(d);
	});
	const spireArrays = unpackSpire(spireData);
	const spireMaterial = materials.shader({
		wgsl: SPIRE_WGSL,
		uniforms: { night: 0 },
		color: '#9d95d8',
		metalness: 1,
		roughness: 0.22,
	});
	const spire = scene.createMesh({
		name: 'spire',
		mesh: geometry.fromArrays({ positions: spireArrays.positions, uvs: spireArrays.uvs, indices: spireArrays.indices, computeNormals: true }),
		material: spireMaterial,
		position: [SPIRE_C[0], 0, SPIRE_C[1]],
		scale: [0.82, 1, 0.82],
		castShadows: true,
		receiveShadows: true,
	});
	spire.setVisible(false);
	hidden.push(spire);

	// ---- The searchlights ------------------------------------------------------------------------
	// Glowing cones from the crown's rim that sweep the sky. The volume of fog that a spot light
	// would light resolves too coarsely at the distance the beams are seen from, and broke them into
	// ragged puffs, so the beam's own surface carries its light instead.
	const cones: { turn: ReturnType<typeof scene.createGroup>; material: ReturnType<typeof materials.shader> }[] = [];
	const coneMesh = geometry.cylinder({ radiusTop: Math.tan(BEAM.angle) * BEAM.length, radiusBottom: 1.2, height: BEAM.length, radialSegments: 48, openEnded: true });
	for (let i = 0; i < 4; i++) {
		const a = i * (Math.PI / 2) + Math.PI / 4;
		const position: [number, number, number] = [Math.sin(a) * (CROWN_R_TOP + 3), FLOOR + CROWN_H + 2, Math.cos(a) * (CROWN_R_TOP + 3)];
		const turn = scene.createGroup({ name: `beam-${i}`, position, dynamic: true });
		const material = materials.shader({
			wgsl: BEAM_WGSL,
			uniforms: { tint: BEAM_COLOURS[i], on: 0, source: position, length: BEAM.length },
			alphaMode: 'blend',
			blending: 'additive',
			depthWrite: false,
			doubleSided: true,
			fog: false,
		});
		scene.createMesh({ name: `beam-cone-${i}`, mesh: coneMesh, material, parent: turn, position: [0, BEAM.length / 2, 0] });
		cones.push({ turn, material });
	}

	// ---- The camera's floor --------------------------------------------------------------------
	const heights = heightGrid(layout);

	// ---- State -----------------------------------------------------------------------------------
	const facades = [towers, shops, houses];
	let litShare = -1;
	let night = -1;
	let pulse = -1;
	let pulseClock = PULSE_EVERY;
	const caustics: [number, number, number] = [0, 0, 0];
	const HIT: RaycastHit = { object: null, instance: -1, point: [0, 0, 0], normal: [0, 0, 0], distance: 0, triangle: -1 };
	const RAY = { maxDistance: 8000 };

	const sendPulse = (slot: PulseSlot, x: number, z: number) => {
		for (const f of facades) f.pulse(slot, x, z);
		if (slot === 'cool') groundMaterial.set({ waveStart: time.now, waveX: x, waveZ: z });
		else groundMaterial.set({ tapStart: time.now, tapX: x, tapZ: z });
	};

	const stage: Stage = {
		name: 'city',
		show() {
			for (const mesh of hidden) mesh.setVisible(true);
			for (const batch of batches) batch.setActiveCount(batch.count);
		},
		constrain(eye) {
			constrainEye(eye, heights);
		},
		update(frame: Frame) {
			const P = frame.presence;
			const hour = frame.hour;
			// The rooms light one by one from the golden hour, most of them by full night, and a few
			// go out again late in the evening.
			const share = 0.02 + 0.06 * smooth(15.5, 17.5, hour) + 0.36 * smooth(17.5, 19.8, hour) - 0.1 * smooth(22.2, 23.6, hour);
			if (Math.abs(share - litShare) > 0.0005) {
				litShare = share;
				for (let k = 0; k < facades.length; k++) facades[k].setLitShare(share);
			}
			const dark = smooth(17.4, 18.9, hour);
			if (Math.abs(dark - night) > 0.001) {
				night = dark;
				groundMaterial.setUniform('night', dark);
				spireMaterial.setUniform('night', dark);
				lampMaterial.setUniform('night', dark);
			}

			// The pulses belong to the city's stop: they fade as the visitor scrolls away.
			const strength = P[STOP.city] * (0.2 + 0.8 * dark);
			if (Math.abs(strength - pulse) > 0.002) {
				pulse = strength;
				for (let k = 0; k < facades.length; k++) facades[k].setPulse(strength);
				groundMaterial.setUniform('pulse', strength);
			}
			if (P[STOP.city] > 0.6 && !frame.reducedMotion) {
				pulseClock += frame.dt;
				if (pulseClock > PULSE_EVERY) {
					pulseClock = 0;
					sendPulse('cool', 0, 0);
				}
			} else if (P[STOP.city] < 0.05) pulseClock = PULSE_EVERY;

			// The searchlights sweep at night, and fade as the camera nears the crown they stand on
			// and over the straight-down view of the speed stop.
			const crownDist = Math.hypot(frame.eye[0], frame.eye[1] - FLOOR, frame.eye[2]);
			const on = smooth(18.2, 19.4, hour) * smooth(90, 260, crownDist) * (1 - smooth(0.1, 0.5, P[STOP.speed]));
			for (let i = 0; i < 4; i++) {
				const yaw = frame.t * 0.2 + i * 1.57;
				const tilt = 0.38 + 0.12 * Math.sin(frame.t * 0.31 + i);
				const cone = cones[i];
				cone.turn.setRotationEuler(tilt, yaw, 0, 'YXZ');
				cone.material.setUniform('on', on);
			}

			// The ripples focus the sun's light on the river's bed by day.
			const sun = (1 - dark) * 0.5;
			caustics[0] = sun;
			caustics[1] = sun * 0.92;
			caustics[2] = sun * 0.8;
			water.setCaustics(caustics);
			water.update();
		},
		tap(origin, direction, frame) {
			if (frame.presence[STOP.city] < 0.5) return false;
			let x: number;
			let z: number;
			if (scene.raycast(origin, direction, RAY, HIT)) {
				x = HIT.point[0];
				z = HIT.point[2];
			} else if (direction[1] < -0.01) {
				const k = -origin[1] / direction[1];
				x = origin[0] + direction[0] * k;
				z = origin[2] + direction[2] * k;
			} else return false;
			if (Math.abs(x) > CITY_HALF + 400 || Math.abs(z) > CITY_HALF + 400) return false;
			sendPulse('warm', x, z);
			return true;
		},
	};
	return stage;
}

/**
 * Keeps the camera's eye out of the buildings: above the crown's floor while over it, clear of the
 * tower's shaft below it, above each roof, and outside the neon street's own corridor, above every
 * wall near it too, so a move between stops looks over the roofs instead of into a facade.
 */
function constrainEye(p: Float32Array, g: Float32Array) {
	const r = Math.hypot(p[0], p[2]);
	if (r < CROWN_R + 3 && p[1] < FLOOR + 3 && p[1] > FLARE_Y - 12) p[1] = FLOOR + 3;
	if (r < TOWER_R + 4 && p[1] <= FLARE_Y - 12) {
		const k = (TOWER_R + 4) / Math.max(r, 0.01);
		p[0] *= k;
		p[2] *= k;
	}
	const i = Math.floor((p[0] + CITY_HALF) / HCELL);
	const j = Math.floor((p[2] + CITY_HALF) / HCELL);
	if (i >= 0 && j >= 0 && i < HN && j < HN) {
		const h = g[j * HN + i];
		if (h > 0 && p[1] < h + 3) p[1] = h + 3;
	}
	// The rule eases in across the corridor's edge, so the camera settles into the street smoothly.
	const inStreet = p[0] > STREET.x0 - 20 && p[0] < STREET.x1 + 20 ? smooth(7, 20, Math.abs(p[2] - STREET.z)) : 1;
	if (inStreet > 0) {
		let m = 0;
		for (let dj = -3; dj <= 3; dj++) {
			for (let di = -3; di <= 3; di++) {
				const a = i + di;
				const c = j + dj;
				if (a >= 0 && c >= 0 && a < HN && c < HN && g[c * HN + a] > m) m = g[c * HN + a];
			}
		}
		const minY = (m + 10) * inStreet;
		if (m > 0 && p[1] < minY) p[1] = minY;
	}
	p[1] = clamp(p[1], 1.2, Infinity);
}

/** The spire's arrays as one block of bytes, for the cache between visits. */
function packSpire(d: { position: Float32Array; index: Uint32Array; theta: Float32Array; height: Float32Array }): Uint8Array {
	const verts = d.theta.length;
	const out = new Float32Array(2 + verts * 5 + d.index.length);
	out[0] = verts;
	out[1] = d.index.length;
	out.set(d.position, 2);
	for (let v = 0; v < verts; v++) {
		out[2 + verts * 3 + v * 2] = d.theta[v] / (Math.PI * 2);
		out[2 + verts * 3 + v * 2 + 1] = d.height[v];
	}
	out.set(d.index, 2 + verts * 5);
	return new Uint8Array(out.buffer);
}

function unpackSpire(bytes: Uint8Array): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
	const f = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
	const verts = f[0];
	const count = f[1];
	return {
		positions: f.slice(2, 2 + verts * 3),
		uvs: f.slice(2 + verts * 3, 2 + verts * 5),
		indices: Uint32Array.from(f.subarray(2 + verts * 5, 2 + verts * 5 + count)),
	};
}
