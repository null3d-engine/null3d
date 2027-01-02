// The ocean: a sea of three bands of waves, each band a square tile with a spectrum of its own, whose
// heights are transformed from that spectrum on the GPU and read back by one surface material. The
// transform runs as a chain of compute passes that a material reads in the same frame, and as a chain
// of fragment passes on WebGL2. The surface follows the camera, sums the bands at their own scales,
// and lights the slopes that the transform gives it.
import {
	type Camera,
	defineFeature,
	FeatureHost,
	type MeshArrays,
	type QualityPreset,
	type RenderPass,
	type ShaderOptions,
	type SketchContext,
} from '@null3d/engine';
import { absorption } from './absorption';
import bandsFallbackShader from './bands.fallback.wgsl';
import bandsShader from './bands.wgsl';
import { cadenceRow, REFLECT_EVERY_MAX, REFLECT_MS, reflectionCadence } from './cadence';
import { cameraPlace } from './camera-world';
import fftFallbackShader from './fft.fallback.wgsl';
import fftShader from './fft.wgsl';
import { meshArrayBytes } from './mesh';
import oceanShader from './ocean.wgsl';
import {
	bakeShoreMap,
	surfMesh as makeSurfMesh,
	washMesh as makeWashMesh,
	type OceanShore,
	type ShoreMap,
	type ShoreShape,
	shoreBandStride,
	shoreShape,
	shoreWaveAt,
} from './shore';
import { GRID, type OceanBand, PASSES, SeaHeights, spectrum } from './spectrum';
import { createWaterState, isWaterState, type WaterState, type WaterStateOptions } from './state';
import washShader from './wash.wgsl';
import { NAMESPACE, WATER_ORDER } from './water';

/** The meters of the gap to the bed over which the water fades to nothing at a shore. */
const SOFTNESS = 0.12;
/** The height at which foam breaks on a crest, in meters. */
const FOAM = 1.1;
/** How far past the camera the sea's mesh reaches, in meters. */
const REACH = 3000;
/** The mesh's segments each way, which the graded grid spends most of near the camera. */
const SEGMENTS = 256;
/** How fast the mesh's cells grow with distance, where one is the even spacing. */
const GRADE = 2.2;
/** The meters between the shore's surf and wash mesh vertices that each preset aims for. */
const SHORE_MESH = [3.2, 2.4, 1.6, 1.2] as const;
/** The most meters between shore mesh vertices that the governor may reach. */
const SHORE_MESH_MAX = 9.6;
/** The shore's time budget in ms a frame at each preset, from Low to Ultra. */
const SHORE_MS = [1.5, 1.5, 2.0, 2.0] as const;
/** The least share of its budget that the governor gives the shore. */
const SHORE_BUDGET_MIN = 0.25;
/** The render order of the surf mesh, just after the sea's own surface so it blends over it. */
const SURF_ORDER = WATER_ORDER + 0.25;
/** Half of the width of the box that holds the sea's surface for the reflection, in meters. */
const WIDE = 1e7;

/**
 * The bands that the sea holds when a page names none: a long swell, a wind sea and the chop on top.
 *
 * @category api/water
 */
export const OCEAN_BANDS: readonly OceanBand[] = [
	{ tile: 512, height: 2.4, wind: 12, direction: 0.6, seed: 1 },
	{ tile: 128, height: 1.1, wind: 9, direction: 0.75, seed: 2 },
	{ tile: 32, height: 0.35, wind: 6, direction: 0.9, seed: 3 },
];

/**
 * The standard material values that the ocean's surface takes.
 *
 * @category api/water
 */
export type OceanMaterialOptions = Omit<
	ShaderOptions<typeof oceanShader>,
	'wgsl' | 'uniforms' | 'textures' | 'sceneInputs'
>;

/**
 * The light that a sea's own water scatters back, for the `body` option of `createOcean`.
 *
 * @category api/water
 */
export interface OceanBody {
	/**
	 * The linear color of the deep water, each part from 0 to 1. Keep a little red in a deep blue: the
	 * default tone curve cuts a color with almost none, which draws a line along one depth.
	 */
	readonly color: readonly [number, number, number];
	/** The meters of depth at which about two thirds of the bed is hidden, above 0. The default is 12. */
	readonly distance?: number;
}

/**
 * Options of `createOcean`.
 *
 * @category api/water
 */
export interface OceanOptions {
	/** The camera that the sea's mesh follows. It stays about the camera in every frame. */
	readonly camera: Camera;
	/** The height of the sea's surface, in meters. It is 0 by default. */
	readonly level?: number;
	/**
	 * The bands of the sea, from two to three, each with the meters of its tile, its significant wave
	 * height, and the wind that shapes it. The default bands are a long swell, a wind sea and chop.
	 */
	readonly bands?: readonly OceanBand[];
	/** How far past the camera the mesh reaches, in meters. It is 3000 by default. */
	readonly reach?: number;
	/**
	 * How far past the camera the mesh's last ring of cells runs, in meters, so that the sea meets a
	 * far horizon while its other cells stay small within `reach`. It ends at `reach` by default.
	 */
	readonly horizon?: number;
	/** The mesh's segments each way. It is 256 by default. */
	readonly segments?: number;
	/** The height at which foam breaks on a crest, in meters. It is 1.1 by default. */
	readonly foam?: number;
	/** The meters of the gap to the bed over which the water fades at a shore. It is 0.12 by default. */
	readonly softness?: number;
	/**
	 * The color that the water itself scatters back, which takes over from the bed as the water
	 * deepens, so a bay runs from its sand through clear shallows to the deep without an edge. The
	 * scene's lights light it, so it darkens at night. The bed shows through the material's `color`,
	 * whose default is dark: give a white one for clear shallows. By default the water has no body
	 * and only filters what lies under it.
	 */
	readonly body?: OceanBody;
	/**
	 * The frames between two draws of the reflection at each preset, which replaces the add-on's own
	 * cadence for the presets that it names. It counts while the camera stands still: a moving one
	 * draws the reflection in every frame.
	 */
	readonly reflectionEvery?: Partial<Record<QualityPreset, number>>;
	/**
	 * False keeps the frame-budget governor from raising the frames between two draws of the
	 * reflection. Between draws the sea shows the reflection of an older camera, so on a moving
	 * camera a raised count reads as a reflection that lags behind what it mirrors. The default,
	 * true, lets the governor trade that for time.
	 */
	readonly reflectionFollowsBudget?: boolean;
	/** The layers that the reflection pass draws, as a 32-bit mask. It is the camera's by default. */
	readonly layers?: number;
	/**
	 * The reflection's size as a share of the render size each way: 1, 0.5 or 0.25. By default it
	 * follows the quality preset's `reflectionScale`.
	 */
	readonly reflectionScale?: 1 | 0.5 | 0.25;
	/** The standard material values, such as the water's tint and its thickness. */
	readonly material?: OceanMaterialOptions;
	/**
	 * A state grid that keeps short ripples, wakes and drifting foam between frames. Give its options
	 * to make one for this sea, or a grid that `createWaterState` made to share it. Without a grid the
	 * sea has none and pays nothing. The lowest quality tier's sea reads no grid: a grid this sea owns
	 * is not made while the tier draws and is made when the tier ends, and a shared grid keeps
	 * stepping for its page while this sea leaves its reads out until the tier ends.
	 */
	readonly state?: WaterState | WaterStateOptions;
	/**
	 * A shore that breaks the swell into surf and leaves a wash on the sand. The sea bakes a map of
	 * the shore's depth and travel time from the options' ground once at setup, and draws its
	 * breakers and the wet line over the ocean's own surface. The sea registers a `shore` feature:
	 * its `shoreMesh` setting gives the aim for the meters between surf and wash mesh vertices, from
	 * 3.2 on Low to 1.2 on Ultra, and the frame-budget governor doubles it up to 9.6. Call
	 * `setShoreDrawn(false)` to leave the shore out for speed; the lowest quality tier does so until
	 * it ends. Without a shore the sea draws none of this and runs no shore code.
	 */
	readonly shore?: OceanShore;
}

/**
 * The shore that a sea baked, as its options gave it.
 *
 * @category api/water
 */
export interface OceanShoreState {
	/** The baked map of depth and travel time. */
	readonly map: ShoreMap;
	/** The shape of its breakers and wash. */
	readonly shape: ShoreShape;
}

/**
 * The sea that `createOcean` made.
 *
 * @category api/water
 */
export interface Ocean {
	/** The height of the sea's surface, in meters. */
	readonly level: number;
	/** The bands of the sea, in the order that they sum. */
	readonly bands: readonly OceanBand[];
	/**
	 * The state grid that the sea reads, when it has one. It is undefined while the lowest quality
	 * tier draws without a grid that this sea owns; a shared grid stays named there, with its
	 * solver passing and the sea's reads left out.
	 */
	readonly state?: WaterState;
	/** The shore that the sea baked, when it has one. */
	readonly shore?: OceanShoreState;
	/** The frames between two draws of the reflection now. */
	readonly reflectionEvery: number;
	/**
	 * Moves the sea's mesh about the camera, and draws the reflection in every frame while that
	 * camera moves or turns. While a page reads `heightAt`, it also works out one band's next
	 * heights ahead. Call once in each frame, after the camera moves and before the engine draws.
	 * For a camera under a parent, such as one on a boat, call it in `onLateUpdate`: in `onUpdate` it
	 * follows such a camera one frame behind.
	 */
	update(): void;
	/**
	 * The height of the sea at a world place, in meters, as the bands sum at the sketch time. This thread
	 * transforms each band a few times a second and blends between, so a read in every frame costs
	 * little. It lies within one to two millimeters of the bands' exact sum.
	 */
	heightAt(x: number, z: number): number;
	/**
	 * @internal The height that one band adds at a world place, in meters, at the sketch time `at`,
	 * or now without one, for the tests.
	 */
	bandHeightAt(band: number, x: number, z: number, at?: number): number;
	/** @internal The pass that holds the bands, which a test reads back. */
	readonly bandsPass: RenderPass;
	/** @internal Turns the transform's passes on or off, for a cost measurement. */
	setTransformEnabled(on: boolean): void;
	/** @internal Draws the sea's surface or leaves it out, for a cost measurement. */
	setSurfaceDrawn(on: boolean): void;
	/**
	 * Draws the shore's breakers, surf and wash, or leaves them out and draws the plain sea for
	 * speed. The shore is on wherever the sea was given one, and the lowest quality tier leaves it
	 * out until the tier ends. This call changes the drawing only: `heightAt` still includes the
	 * shore wave.
	 */
	setShoreDrawn(on: boolean): void;
	/** Removes the surface with its mesh, the transform's passes, the reflection and the material. */
	destroy(): void;
}

/** The default meters of depth over which the water's own color takes over from the bed. */
const BODY_DISTANCE = 12;
/** The largest share of a pixel that the wet film covers. */
const WASH_ALPHA = 0.55;
/** The wet film's linear color: a warm damp-sand tone, a little darker than the pale beach sand. */
const WET_FILM = [0.26, 0.185, 0.105] as const;
/** The roughness of the wet sand's film. */
const WASH_ROUGHNESS = 0.5;
/** The passes that the add-on added, so that each reflection names a texture of its own. */
let reflections = 0;

/**
 * The sea's mesh: a square grid that grows coarser with distance, so the camera keeps fine waves. Its
 * last ring of cells runs on to `horizon`, which adds sea without a triangle more.
 */
export function oceanMesh(reach: number, segments: number, horizon = reach): MeshArrays {
	const count = segments + 1;
	const positions = new Float32Array(count * count * 3);
	const normals = new Float32Array(count * count * 3);
	const uvs = new Float32Array(count * count * 2);
	const indices = new Uint32Array(segments * segments * 6);
	// The cell at `share` of the way out covers `share` of the reach, raised to a power so that the
	// cells near the camera are small and those far away are large.
	const place = (line: number): number => {
		if (line === 0 || line === segments) return line === 0 ? -horizon : horizon;
		const share = (line / segments) * 2 - 1;
		return Math.sign(share) * Math.abs(share) ** GRADE * reach;
	};
	for (let j = 0; j < count; j++)
		for (let i = 0; i < count; i++) {
			const at = j * count + i;
			positions[at * 3] = place(i);
			positions[at * 3 + 1] = 0;
			positions[at * 3 + 2] = place(j);
			normals[at * 3 + 1] = 1;
			uvs[at * 2] = i / segments;
			uvs[at * 2 + 1] = j / segments;
		}
	for (let j = 0; j < segments; j++)
		for (let i = 0; i < segments; i++) {
			const at = j * count + i;
			const to = (j * segments + i) * 6;
			indices[to] = at;
			indices[to + 1] = at + count;
			indices[to + 2] = at + 1;
			indices[to + 3] = at + 1;
			indices[to + 4] = at + count;
			indices[to + 5] = at + count + 1;
		}
	return { positions, normals, uvs, indices };
}

/** The bands that a call asks for, refused when they cannot make a sea. */
function bandList(bands: readonly OceanBand[] | undefined): readonly OceanBand[] {
	const list = bands ?? OCEAN_BANDS;
	if (list.length < 2 || list.length > 3)
		throw new Error('@null3d/water: an ocean takes two or three bands');
	for (const band of list) {
		if (!(band.tile > 0) || !Number.isFinite(band.tile))
			throw new Error('@null3d/water: a band needs a tile above 0 meters');
		if (!(band.height >= 0) || !Number.isFinite(band.height))
			throw new Error('@null3d/water: a band needs a height of 0 meters or more');
	}
	return list;
}

/** The deep water's color and distance as the shader takes them, refused when they make no sea. */
function bodyValues(body: OceanBody | undefined): readonly [number, number, number, number] {
	// A distance of zero leaves the color out.
	if (!body) return [0, 0, 0, 0];
	const { color, distance = BODY_DISTANCE } = body;
	if (color.length !== 3 || !color.every((part) => part >= 0 && part <= 1))
		throw new Error("@null3d/water: an ocean's body needs a color of three numbers from 0 to 1");
	if (!(distance > 0) || !Number.isFinite(distance))
		throw new Error("@null3d/water: an ocean's body needs a distance above 0 meters");
	return [color[0], color[1], color[2], distance];
}

/**
 * Makes a sea of waves in a scene: the transform's passes, the material that reads them, and the
 * reflection that mirrors the sky and the far shore. The sea's mesh follows the camera, and the
 * surface moves its vertices and lights its slopes from the transform's heights.
 *
 * @category api/water
 */
export function createOcean(ctx: SketchContext, options: OceanOptions): Ocean {
	const { scene, geometry, materials, textures, render, quality } = ctx;
	const camera = options.camera;
	const level = options.level ?? 0;
	const bands = bandList(options.bands);
	const body = bodyValues(options.body);
	const { attenuationColor = '#2e6f68', attenuationDistance = 1.5 } = options.material ?? {};
	const absorbs = absorption(attenuationColor, attenuationDistance);
	const tiles = bands.map((band) => band.tile);
	while (tiles.length < 3) tiles.push(1);
	const layerCount = bands.length;
	const foam = options.foam ?? FOAM;
	const softness = options.softness ?? SOFTNESS;
	const reach = options.reach ?? REACH;
	const segments = options.segments ?? SEGMENTS;
	const horizon = options.horizon ?? reach;
	// A last ring that ends short of the cells inside it would fold the mesh over itself.
	if (!(horizon >= reach) || !Number.isFinite(horizon))
		throw new Error("@null3d/water: an ocean's horizon must be a finite number from its reach up");
	// The state grid, when the sea has one: its options make one that this sea owns, or a page
	// shares the grid that it made. The lowest quality tier starts without the owned grid and
	// makes it when the tier ends.
	const stateOptions = options.state && !isWaterState(options.state) ? options.state : undefined;
	let state: WaterState | undefined;
	let ownState = false;
	if (options.state) {
		if (isWaterState(options.state)) state = options.state;
		else if (!quality.governor.lowest) {
			ownState = true;
			state = createWaterState(ctx, options.state);
		}
	}

	// Each band's spectrum, uploaded once as a layer of one texture. The spectrum holds the waves'
	// amplitudes and phases, and the transform only turns them through time.
	const spectra = new Float32Array(GRID * GRID * 4 * layerCount);
	for (let band = 0; band < layerCount; band++) {
		spectra.set(spectrum(bands[band] as OceanBand, GRID), band * GRID * GRID * 4);
	}
	const waves = textures.fromData({
		width: GRID,
		height: GRID,
		depth: layerCount,
		format: 'rgba16float',
		data: spectra,
		remake: () => spectra,
		colorSpace: 'linear',
		filter: 'nearest',
	});

	// The transform's passes: one stage each, the horizontal axis' stages first, then the vertical
	// axis'. Each pass reads the pass before it, and the first reads the spectrum.
	const passes: RenderPass[] = [];
	let source = waves;
	for (let stage = 0; stage < PASSES; stage++) {
		const pass = render.addPass({
			kind: 'compute',
			description: defineFeature({
				name: `ocean-waves-${stage}`,
				frame: 'background',
				kind: 'compute',
				outputs: { [`oceanWaves${stage}`]: { default: 'black' } },
			}),
			wgsl: fftShader,
			fallback: { wgsl: fftFallbackShader },
			format: 'rgba16float',
			size: [GRID, GRID],
			layers: layerCount,
			values: [stage, tiles[0] as number, tiles[1] as number, tiles[2] as number],
			textures: [source],
			name: `ocean-waves-${stage}`,
		});
		passes.push(pass);
		source = textures.fromPass(pass);
	}
	// The heights arrive in the transform's own units, a spread of one. This pass scales each band to
	// its own height and adds the slopes that the heights beside it give. Its last row and column
	// repeat the tile's first ones, so a filtered read blends across the edge where two tiles meet.
	const bandPass = render.addPass({
		kind: 'compute',
		description: defineFeature({
			name: 'ocean-bands',
			frame: 'background',
			kind: 'compute',
			outputs: { oceanBands: { default: 'black' } },
		}),
		wgsl: bandsShader,
		fallback: { wgsl: bandsFallbackShader },
		format: 'rgba16float',
		size: [GRID + 1, GRID + 1],
		layers: layerCount,
		values: [
			(bands[0]?.height as number) / 4,
			(bands[1]?.height as number) / 4,
			(bands[2]?.height ?? bands[1]?.height ?? 0) / 4,
			0,
			tiles[0] as number,
			tiles[1] as number,
			tiles[2] as number,
			0,
		],
		textures: [source],
		name: 'ocean-bands',
	});
	const field = textures.fromPass(bandPass);

	// The mirror of the scene above the water, which the surface bends with its slopes.
	// The mesh goes where the camera goes, so the box that holds it is as wide as any world. A band's
	// height is four times the spread of its waves, and no crest stands six spreads over the level.
	const room = 1.5 * bands.reduce((sum, band) => sum + band.height, 0);
	const surface = [{ min: [-WIDE, level - room, -WIDE], max: [WIDE, level + room, WIDE] }] as const;
	const reflection = render.addPass({
		kind: 'reflection',
		shownBy: surface,
		writes: reflections === 0 ? 'oceanMirror' : `oceanMirror${reflections + 1}`,
		plane: { point: [0, level, 0] },
		...(options.layers !== undefined && { layers: options.layers }),
		...(options.reflectionScale !== undefined && { scale: options.reflectionScale }),
	});
	reflections++;
	const mirror = textures.fromPass(reflection);

	// The shore, when the sea has one: its map is baked once, and its breakers and wash are the
	// add-on's own meshes. The surf band is the ocean's material at a finer mesh in the shallows.
	let shore: OceanShoreState | undefined;
	if (options.shore) {
		const shape = shoreShape(options.shore);
		shore = { map: bakeShoreMap(options.shore, shape), shape };
	}
	const shoreTexture = shore
		? textures.fromData({
				width: shore.map.width,
				height: shore.map.height,
				format: 'rgba16float',
				data: shore.map.data,
				remake: () => shore.map.data,
				colorSpace: 'linear',
				filter: 'linear',
			})
		: mirror;
	const shoreOrigin: [number, number] = shore ? [shore.map.origin[0], shore.map.origin[1]] : [0, 0];
	const shoreShapeRow: [number, number, number, number] = shore
		? [shore.shape.period, shore.shape.breakHeight, shore.shape.breakDepth, shore.shape.runUp]
		: [1, 1, 1, 0];
	const NO_STATE_BOX: readonly [number, number, number, number] = [0, 0, 0, 0];
	const stateBox = (): readonly [number, number, number, number] =>
		state ? [state.origin[0], state.origin[1], state.size[0], state.size[1]] : NO_STATE_BOX;
	let stateLayer = 0;
	let stateTexture = state?.texture ?? mirror;
	// The lowest quality tier pauses the state grid: its update and its read stop while the tier
	// draws, and both come back with the tier's end.
	let statePaused = quality.governor.lowest;
	const stateBoxNow = (): readonly [number, number, number, number] =>
		statePaused ? NO_STATE_BOX : stateBox();
	// The shore's size is zeroed when its breakers and wash are left out, so the sea reads as a
	// plain sea without them. The lowest quality tier leaves the shore out at runtime for speed.
	let shoreDrawn = true;
	const shoreOnNow = (): boolean => shoreDrawn && !quality.governor.lowest;
	const shoreSizeNow = (): [number, number] =>
		shoreOnNow() && shore ? [shore.map.size[0], shore.map.size[1]] : [0, 0];
	/** Makes a sea material with the state texture that the grid holds now. */
	const makeOceanMaterial = (surf: number) => {
		const shoreSize = shoreSizeNow();
		return materials.shader({
			color: '#0b3444',
			roughness: 0.04,
			metalness: 0,
			ior: 1.33,
			transmission: 1,
			doubleSided: true,
			alphaMode: 'blend',
			thickness: 0.6,
			...options.material,
			// The sea and the surf overlap across the cross-fade band, so neither writes depth while
			// a shore exists and the surf draws over the sea by its own order.
			...(shore ? { depthWrite: false } : {}),
			attenuationColor,
			attenuationDistance,
			wgsl: oceanShader,
			sceneInputs: ['sceneDepth'],
			textures: { bands: field, mirror, surfaceState: stateTexture, shoreMap: shoreTexture },
			uniforms: {
				tiles: [tiles[0] as number, tiles[1] as number, tiles[2] as number] as [
					number,
					number,
					number,
				],
				foam,
				count: layerCount,
				softness,
				body,
				absorption: absorbs,
				stateBox: stateBoxNow(),
				stateLayer,
				surf,
				shoreOrigin,
				shoreSize,
				shoreShape: shoreShapeRow,
			},
		});
	};
	let material = makeOceanMaterial(0);
	// The waves move the grid's vertices in the shader, so the flat grid takes no levels.
	const grid = geometry.fromArrays({ ...oceanMesh(reach, segments, horizon), levels: false });
	const mesh = scene.createMesh({
		mesh: grid,
		material,
		position: [0, level, 0],
		receiveShadows: true,
	});
	mesh.setRenderOrder(WATER_ORDER);
	// The sea's own mesh hands the shallow water to the finer surf band, which reads the same
	// shader with its own setting and cross-fades with the sea at the depth past the break.
	let surfMaterial: ReturnType<typeof materials.shader> | undefined;
	let surfGeometry: ReturnType<typeof geometry.fromArrays> | undefined;
	let surfObject: ReturnType<typeof scene.createMesh> | undefined;
	let washMaterial: ReturnType<typeof materials.shader> | undefined;
	let washGeometry: ReturnType<typeof geometry.fromArrays> | undefined;
	let washObject: ReturnType<typeof scene.createMesh> | undefined;
	let surfBytes = 0;
	let washBytes = 0;
	let shoreStride = 0;
	if (shore) {
		surfMaterial = makeOceanMaterial(1);
		const surfArrays = makeSurfMesh(shore.map, shore.shape, SHORE_MESH[2]);
		const washArrays = makeWashMesh(shore.map, shore.shape, SHORE_MESH[2]);
		surfBytes = meshArrayBytes(surfArrays);
		washBytes = meshArrayBytes(washArrays);
		shoreStride = shoreBandStride(shore.map, SHORE_MESH[2]);
		surfGeometry = geometry.fromArrays(surfArrays);
		surfObject = scene.createMesh({
			mesh: surfGeometry,
			material: surfMaterial,
			position: [0, level, 0],
			receiveShadows: true,
		});
		surfObject.setRenderOrder(SURF_ORDER);
		washMaterial = materials.shader({
			color: '#ffffff',
			roughness: 0.3,
			metalness: 0,
			ior: 1.33,
			doubleSided: true,
			alphaMode: 'blend',
			thickness: 0.1,
			depthWrite: false,
			depthBias: { constant: -4, slopeScale: -4 },
			wgsl: washShader,
			textures: { shoreMap: shoreTexture },
			uniforms: {
				shoreBox: [shoreOrigin[0], shoreOrigin[1], shore.map.size[0], shore.map.size[1]] as [
					number,
					number,
					number,
					number,
				],
				shoreShape: shoreShapeRow,
				wash: [shore.shape.dryTime, WASH_ALPHA, 0, 0] as [number, number, number, number],
				film: [WET_FILM[0], WET_FILM[1], WET_FILM[2], WASH_ROUGHNESS] as [
					number,
					number,
					number,
					number,
				],
			},
		});
		washGeometry = geometry.fromArrays(washArrays);
		washObject = scene.createMesh({
			mesh: washGeometry,
			material: washMaterial,
			position: [0, level, 0],
			castShadows: false,
			receiveShadows: true,
		});
		washObject.setRenderOrder(WATER_ORDER - 0.5);
	}

	/** Rebuilds the surf and wash meshes when the shore mesh stride changes. */
	const applyShoreMesh = (cell: number): void => {
		if (!shore || !surfObject || !washObject) return;
		const stride = shoreBandStride(shore.map, cell);
		if (stride === shoreStride) return;
		const surfArrays = makeSurfMesh(shore.map, shore.shape, cell);
		const washArrays = makeWashMesh(shore.map, shore.shape, cell);
		const nextSurf = geometry.fromArrays(surfArrays);
		const nextWash = geometry.fromArrays(washArrays);
		const previousSurf = surfGeometry;
		const previousWash = washGeometry;
		surfObject.setMesh(nextSurf);
		washObject.setMesh(nextWash);
		surfGeometry = nextSurf;
		washGeometry = nextWash;
		surfBytes = meshArrayBytes(surfArrays);
		washBytes = meshArrayBytes(washArrays);
		shoreStride = stride;
		previousSurf?.destroy();
		previousWash?.destroy();
	};
	let shoreShown = true;
	/** Applies the shore's visibility and its uniforms to the surface and the surf. */
	const applyShoreDrawn = (): void => {
		const on = shoreOnNow();
		if (on === shoreShown) return;
		shoreShown = on;
		surfObject?.setVisible(on);
		washObject?.setVisible(on);
		const size = shoreSizeNow();
		material.setUniform('shoreSize', size);
		surfMaterial?.setUniform('shoreSize', size);
	};

	// The feature carries the cadence through the sketch's quality, as the river and lake water does.
	let every = 1;
	// The sea's reflection draws in every frame while the camera that it follows moves or turns.
	const cadence = reflectionCadence(camera, (next) => render.setPassEvery(reflection, next));
	const host = new FeatureHost({
		quality,
		tier: ctx.engine.capabilities.tier,
		page: ctx.page,
		namespace: NAMESPACE,
	});
	host.add(
		defineFeature({
			name: 'ocean',
			settings: {
				reflectionEvery: {
					presets: cadenceRow(options.reflectionEvery),
					values: { min: 1, max: REFLECT_EVERY_MAX, whole: true },
					...(options.reflectionFollowsBudget !== false && { governor: 'double' as const }),
				},
			},
			budget: { presets: REFLECT_MS, min: 0.25 },
			quality: (_preset, _settings, own) => {
				every = own.settings.reflectionEvery as number;
				// The pass carries its cadence itself, so no frame recompiles the graph.
				cadence.budget(every);
			},
		}),
	);

	if (shore) {
		host.add(
			defineFeature({
				name: 'shore',
				settings: {
					shoreMesh: {
						presets: SHORE_MESH,
						values: { min: 0.8, max: SHORE_MESH_MAX },
						governor: 'double',
					},
				},
				budget: { presets: SHORE_MS, min: SHORE_BUDGET_MIN },
				memory: () => shoreTexture.bytes + surfBytes + washBytes,
				quality: (_preset, _settings, own) => {
					applyShoreMesh(own.settings.shoreMesh as number);
				},
			}),
		);
	}

	const eye: [number, number, number] = [0, 0, 0];
	// The sea on this thread, which a page that never reads it does without.
	let heights: SeaHeights | undefined;
	const now = new Float64Array(1);
	const place = new Float64Array(3);
	/** The heights that the bands add at `place`, a list since a call makes an object of a fraction. */
	const readPlace = (only: number): Float64Array => {
		heights ??= new SeaHeights(
			bands,
			bands.map((_, band) =>
				spectra.subarray(band * GRID * GRID * 4, (band + 1) * GRID * GRID * 4),
			),
		);
		heights.read(place, only);
		return heights.height;
	};
	return {
		level,
		bands,
		get state() {
			return quality.governor.lowest && ownState ? undefined : state;
		},
		shore,
		get reflectionEvery() {
			return every;
		},
		update() {
			const lowest = quality.governor.lowest;
			if (!lowest && !state && stateOptions) {
				ownState = true;
				state = createWaterState(ctx, stateOptions);
			}
			// The tier reads no grid. A grid this sea owns stops its solver pass while the tier
			// draws; a shared grid keeps stepping for its page, with only this sea's reads off.
			const paused = lowest && ownState && state !== undefined;
			if ((state || stateOptions) && lowest !== statePaused) {
				statePaused = lowest;
				// Only a grid the sea owns is paused; a shared grid is the page's own, which the sea
				// leaves as it found it.
				if (state && ownState) state.setEnabled(!paused);
				const box = stateBoxNow();
				material.setUniform('stateBox', [...box]);
				surfMaterial?.setUniform('stateBox', [...box]);
			}
			if (state && !paused) {
				if (state.texture !== stateTexture) {
					stateTexture = state.texture;
					stateLayer = stateTexture.layer;
					const previous = material;
					material = makeOceanMaterial(0);
					mesh.setMaterial(material);
					previous.destroy();
					if (surfMaterial && surfObject) {
						const previousSurf = surfMaterial;
						surfMaterial = makeOceanMaterial(1);
						surfObject.setMaterial(surfMaterial);
						previousSurf.destroy();
					}
				}
				state.update();
				const layer = state.texture.layer;
				if (layer !== stateLayer) {
					stateLayer = layer;
					material.setUniform('stateLayer', stateLayer);
					surfMaterial?.setUniform('stateLayer', stateLayer);
				}
			}
			now[0] = ctx.time.now;
			heights?.prepare(now);
			cameraPlace(camera, eye);
			mesh.setPosition(eye[0], level, eye[2]);
			// The lowest quality tier draws the reflection in every 16th frame at rest, and gives the
			// budget back when it leaves. The host calls a feature only when a setting changes, so the
			// tier's own state is read here, where it costs a comparison.
			cadence.lowest(quality.governor.lowest);
			cadence.follow();
			applyShoreDrawn();
		},
		heightAt(x, z) {
			place[0] = x;
			place[1] = z;
			place[2] = ctx.time.now;
			const swell = level + (readPlace(-1)[0] as number);
			return shore ? swell + shoreWaveAt(shore.map, x, z, ctx.time.now, shore.shape) : swell;
		},
		bandHeightAt(band, x, z, at) {
			place[0] = x;
			place[1] = z;
			place[2] = at ?? ctx.time.now;
			return readPlace(band)[0] as number;
		},
		bandsPass: bandPass,
		setTransformEnabled(on) {
			for (const pass of passes) render.setPassEnabled(pass, on);
			render.setPassEnabled(bandPass, on);
		},
		setSurfaceDrawn(on) {
			mesh.setVisible(on);
			surfObject?.setVisible(on);
			washObject?.setVisible(on);
			render.setPassShownBy(reflection, on ? surface : []);
		},
		setShoreDrawn(on) {
			shoreDrawn = on;
			applyShoreDrawn();
		},
		destroy() {
			host.destroy();
			mesh.destroy();
			grid.destroy();
			material.destroy();
			surfObject?.destroy();
			surfGeometry?.destroy();
			surfMaterial?.destroy();
			washObject?.destroy();
			washGeometry?.destroy();
			washMaterial?.destroy();
			if (shore) shoreTexture.destroy();
			if (ownState) state?.destroy();
			render.removePass(reflection);
			render.removePass(bandPass);
			// Each transform stage reads the one before it, so the last stage goes first.
			for (let k = passes.length - 1; k >= 0; k--) render.removePass(passes[k] as RenderPass);
			// The band and mirror textures belong to their passes, which go with them; the
			// spectrum's data texture is the add-on's own.
			waves.destroy();
		},
	};
}
