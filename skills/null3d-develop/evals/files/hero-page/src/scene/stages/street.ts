// The neon street stop: a wet street at night in the rain, lit by hundreds of real lights. Shop
// windows, street lamps and the cars' head and tail lamps are point and spot lights, which the
// engine's clustered lighting shades all at once. The neon signs and tubes are tube and rectangle
// area lights, so their shapes shine in the wet road. The road reflects the street through the
// engine's screen-space reflections, the lamps cast cones through the volumetric mist, and decals
// lay puddles, road paint and posters. The weather add-on brings the rain, the water on the road
// and the splashes. A tap on a sign cycles its colour; a tap on a window or a car sends out rays of
// light. Rain falls only at this stop, and swells and eases while the visitor stays.
import { color, type InstanceOptions, type Light, type MeshGeometry, type PointLight, type QualityPreset, type RaycastHit, type SpotLight } from '@null3d/engine';
import { createParticles, particleTextures } from '@null3d/particles';
import { lerp, mulberry32, smooth } from '../../lib/util.ts';
import { createRain, createSplashes, createWetSurface } from '../addons/weather/index.ts';
import type { Frame, Stage, StageContext } from '../stage.ts';
import { STOP } from '../stops.ts';
import { laneCarX, streetTraffic, trafficClock } from '../traffic-shared.ts';
import { CELL, ROAD_HALF, STREET } from '../world.ts';
import { createBursts, CAR, WINDOW } from './street-bursts.ts';
import { POSTER_KINDS, posterTexture, puddleTexture, roadWordTexture, signAtlas, stripeTexture } from './street-art.ts';

/** What each quality preset draws. Phones (Low) hold their frame rate with fewer lights and lighter rain. */
const BUDGET: Record<QualityPreset, Budget> = {
	low: { shopLights: 1, windowLights: 0, carLights: 6, carReach: 50, areaLights: 6, lampShadows: 0, streaks: 1600, splashes: 90, steam: 5, cones: true },
	medium: { shopLights: 2, windowLights: 40, carLights: 12, carReach: 80, areaLights: 12, lampShadows: 0, streaks: 3200, splashes: 200, steam: 8, cones: false },
	high: { shopLights: 2, windowLights: 100, carLights: 20, carReach: 120, areaLights: 24, lampShadows: 6, streaks: 4800, splashes: 320, steam: 11, cones: false },
	ultra: { shopLights: 2, windowLights: 160, carLights: 28, carReach: 160, areaLights: 36, lampShadows: 10, streaks: 6400, splashes: 480, steam: 14, cones: false },
};
interface Budget {
	/** Point lights in front of each shop front. */
	shopLights: number;
	/** Point lights at lit windows on the upper floors, for the whole street. */
	windowLights: number;
	/** Cars near the camera that carry real head and tail lights, and how far from it they do. */
	carLights: number;
	carReach: number;
	/** Neon tube and sign lights, the ones nearest the stop's view first. */
	areaLights: number;
	/**
	 * The street lamps nearest the stop's view that cast shadows, through their cones in the mist
	 * too. Each takes a tile of the shadow atlas that every stage shares, and draws it again while
	 * a car moves under it, so the count stays well under the preset's tiles.
	 */
	lampShadows: number;
	streaks: number;
	splashes: number;
	steam: number;
	/** Faint cones of light under the lamps where the preset draws no volumetric mist. */
	cones: boolean;
}

/** The light scene: a few neon lights and car lamps, light rain, and no shop or window lights. */
const LITE_BUDGET: Budget = {
	shopLights: 0,
	windowLights: 0,
	carLights: 2,
	carReach: 25,
	areaLights: 3,
	lampShadows: 0,
	streaks: 500,
	splashes: 20,
	steam: 1,
	cones: true,
};

const NEON = ['#ff3fa4', '#3ff0ff', '#9a6bff', '#ffb030', '#4dff9a', '#ff4848', '#4d7bff'] as const;
const NEON_LINEAR = NEON.map(linear);

/**
 * The signs: x along the street, the side (-1 north, 1 south), blade signs stand out from the wall
 * and face along the street while flat ones hang on the wall, their size and height, their first
 * colour and their word.
 */
const SIGNS = [
	{ x: -292, side: 1, blade: true, w: 2.4, h: 7, y: 9, c: 0, word: 'HOTEL' },
	{ x: -281, side: -1, blade: true, w: 2.2, h: 6, y: 7.5, c: 1, word: 'RAMEN' },
	{ x: -268, side: 1, blade: true, w: 2.0, h: 4.6, y: 6.5, c: 3, word: 'BAR' },
	{ x: -257, side: -1, blade: true, w: 2.6, h: 8, y: 10, c: 2, word: 'ARCADE' },
	{ x: -244, side: 1, blade: true, w: 2.2, h: 5.4, y: 8, c: 4, word: '24H' },
	{ x: -230, side: -1, blade: true, w: 2.0, h: 5, y: 7, c: 0, word: 'OPEN' },
	{ x: -216, side: 1, blade: true, w: 2.4, h: 7.5, y: 11, c: 6, word: 'CINEMA' },
	{ x: -203, side: -1, blade: true, w: 2.2, h: 6, y: 8.5, c: 3, word: 'NOODLE' },
	{ x: -270, side: -1, blade: false, w: 9, h: 2.2, y: 4.8, c: 5, word: 'KARAOKE' },
	{ x: -250, side: 1, blade: false, w: 8, h: 2, y: 4.6, c: 1, word: 'BOOKS' },
	{ x: -238, side: -1, blade: false, w: 7, h: 2.6, y: 5.2, c: 2, word: 'CUBE' },
	{ x: -190, side: 1, blade: false, w: 8, h: 2, y: 4.8, c: 4, word: 'CAFE' },
];
/** The steam grate in the road. */
const GRATE = [-266, STREET.z + 2.2] as const;
/** Where the stop's view looks from: the area lights nearest it shade first. */
const VIEW_AT = [-280, 4, STREET.z] as const;
/** The facade's grid on the street's buildings, as the city stage draws it: shop cells, then window bays and floors. */
const SHOP_CELL = 11;
const BAY = 3.04;
const SHOP_TOP = 4.5;
const FLOOR_H = 3.6;
/** Lamps every so many metres along both pavements, and their height. */
const LAMP_STEP = 22;
const LAMP_Y = 7;
/** The car hull of the traffic stage: half length, half width, belly and roof. */
const CAR_HALF = 2.15;
const CAR_SIDE = 0.9;
const CAR_LOW = 0.12;
const CAR_HIGH = 1.57;
/** How far past the street's ends a car still carries its lights, fading in and out. */
const CAR_MARGIN = 40;

/** The road, the pavements and the water on them. The block between the markers is the weather add-on's, copied whole. */
const roadWgsl = /* wgsl */ `
#import null3d::noise::{value2}
#import null3d::reflection::{reflection_uv}

var wetMirror: texture_2d<f32>;

struct Uniforms { street: vec4f, wet0: vec4f, wet1: vec4f, wet2: vec4f }

// <wet-surface>
/// The water depth at a place from two octaves of value noise, for a scene with no puddle map. The
/// scale is the width of the largest puddles in meters, and the result runs from 0 for dry ground
/// to 1 for deep water.
fn wet_noise_depth(p: vec2f, scale: f32) -> f32 {
    let large = value2(p / max(scale, 1e-3));
    let small = value2(p / max(scale * 0.37, 1e-3) + 13.0);
    return large * 0.68 + small * 0.32;
}

/// Adds water to a surface. The state is the scene's surface, which this returns wetted; the depth
/// is the scene's own water depth, from a map or from wet_noise_depth, where 0 is dry ground. The
/// vectors carry the look:
/// wet0 = (puddle coverage, edge softness, ripple cell in meters, ripples a second),
/// wet1 = (darken, planar mirror share, wet roughness, ripple strength),
/// wet2 = (time, rain, grain scale, dry asphalt's share of the planar mirror).
/// The surface faces up, as a road or a floor does.
fn wet_surface(
    state: Surface,
    input: SurfaceInput,
    depth: f32,
    wet0: vec4f,
    wet1: vec4f,
    wet2: vec4f,
) -> Surface {
    var s = state;
    let p = input.worldPosition.xz;
    let rain = clamp(wet2.y, 0.0, 1.0);
    let edge = 1.0 - wet0.x;
    let water = smoothstep(edge, edge + max(wet0.y, 1e-4), depth) * rain;
    // The asphalt between the puddles keeps its grain, but rain has darkened and smoothed it, and
    // it shows a share of the planar mirror that its grain breaks into streaks.
    let road = (1.0 - water) * clamp(wet2.w, 0.0, 1.0) * rain;
    if (water <= 0.0 && road <= 0.0) {
        return s;
    }

    // Rain rings: one drop at a time in each cell, its place and its moment from the cell's hash.
    // The cell is wet0.z meters across, and its ring grows and fades over a second or so.
    let cell = floor(p / max(wet0.z, 1e-3));
    let jitter = (vec2f(value2(cell), value2(cell + 17.0)) - 0.5) * 0.35;
    let at = fract(p / max(wet0.z, 1e-3)) - 0.5 - jitter;
    let phase = fract(wet2.x * wet0.w + value2(cell + 3.0));
    let radius = phase * 0.42;
    let d = (length(at) - radius) / 0.07;
    let ring = exp(-d * d) * (1.0 - phase) * water;
    let tilt = normalize(at + vec2f(1e-4, 1e-4)) * ring * wet1.w;

    // The planar mirror, where the scene gave one. The branch is on a uniform, so the sample is
    // uniform; the texture coordinates are not, which textureSampleLevel allows.
    var mirrored = vec3f(0.0);
    if (wet1.y > 0.0) {
        // The asphalt's grain moves each pixel's sample across the mirror, so each reflected light
        // leaves a short broken streak on the wet road, while a puddle stays a clean mirror.
        let grain = vec2f(value2(p * wet2.z), value2(p * wet2.z + 29.0)) - 0.5;
        let smear = grain * vec2f(0.004, 0.3) * (1.0 - water);
        let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
        mirrored = textureSampleLevel(
            wetMirror,
            wetMirrorSampler,
            reflection_uv(clip, tilt * 0.08 + smear),
            0.0,
        ).rgb;
    }

    // Water darkens the surface and smooths it, and the rings bend its normal. Light from the
    // mirror direction takes the place of the environment's reflection where the water shows.
    s.baseColor = s.baseColor * mix(1.0, wet1.x, water);
    s.roughness = mix(s.roughness, wet1.z, water);
    s.normal = normalize(mix(s.normal, vec3f(tilt.x, 1.0, tilt.y), water));
    s.reflection = vec4f(mirrored, clamp(wet1.y, 0.0, 1.0) * (water + road));
    return s;
}
// </wet-surface>

/// The street: dark asphalt with a dashed centre line and a steam grate, and pavements of square
/// slabs. Rain smooths both, and the puddles gather on the road.
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let across = abs(p.y - material.street.x);
    let walk = step(material.street.y, across);
    let grain = value2(p * 2.0);
    let slab = fract(p / 1.5);
    let joint = step(0.04, min(slab.x, slab.y));
    let tar = vec3f(0.03, 0.03, 0.036) * (0.8 + 0.4 * grain);
    let stone = vec3f(0.13, 0.125, 0.13) * (0.85 + 0.15 * joint) * (0.9 + 0.2 * value2(floor(p / 1.5)));
    s.baseColor = mix(tar, stone, walk);
    let dash = (1.0 - step(0.12, across)) * step(0.5, fract(p.x / 6.0)) * (1.0 - walk);
    s.baseColor = mix(s.baseColor, vec3f(0.55, 0.53, 0.46), dash * 0.7);
    let g = abs(p - material.street.zw);
    let grate = 1.0 - step(1.6, max(g.x, g.y));
    let bars = step(0.5, fract(p.x * 2.5));
    s.baseColor = mix(s.baseColor, vec3f(0.015) + vec3f(0.05) * bars, grate);
    s.roughness = mix(0.38, 0.62, walk);
    s.metalness = grate * 0.8;
    // Water lies on top faces only: the curbs' sides stay as they are.
    let up = smoothstep(0.6, 0.9, input.normal.y);
    let depth = wet_noise_depth(p, 7.0) * mix(1.0, 0.55, walk) * up;
    return wet_surface(s, input, depth, material.wet0, material.wet1, material.wet2);
}
`;

/** Signs: the word's tubes from the atlas in the row's colour, flickering a little, over dark enamel. */
const signWgsl = /* wgsl */ `
var glyphs: texture_2d<f32>;

struct Uniforms { glow: f32, time: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let r = object.values;
    let g = textureSample(glyphs, glyphsSampler, mix(r.xy, r.zw, input.uv));
    let tint = input.vertexColor.rgb;
    let seed = input.vertexColor.a;
    let flick = 0.88 + 0.12 * step(0.2, fract(sin(floor(material.time * 12.0) * 12.9 + seed * 78.2) * 43758.5));
    // By day the glass tubes show pale against the enamel, barely lit.
    s.baseColor = vec3f(0.012, 0.011, 0.016) + mix(vec3f(0.5), tint, 0.35) * g.r * 0.4;
    s.roughness = 0.3;
    s.metalness = 0.0;
    s.emissive = tint * (g.r * 3.2 + g.g * 0.5) * flick * material.glow;
    return s;
}
`;

/** Lit parts: lamp housings and neon tubes, in the row's colour. */
const glowWgsl = /* wgsl */ `
struct Uniforms { glow: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.04);
    s.roughness = 0.3;
    s.emissive = input.vertexColor.rgb * material.glow;
    return s;
}
`;

/** The faint cones of lit rain under the lamps, for a preset that draws no volumetric mist. */
const coneWgsl = /* wgsl */ `
struct Uniforms { on: f32, top: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let along = clamp((material.top - input.worldPosition.y) / material.top, 0.0, 1.0);
    let facing = abs(dot(input.normal, input.viewDirection));
    let close = smoothstep(5.0, 14.0, length(input.relativePosition));
    let a = facing * facing * (1.0 - along * 0.3) * pow(along, 0.6) * 0.12 * material.on * close;
    s.baseColor = vec3f(0.0);
    s.emissive = vec3f(1.0, 0.72, 0.42) * a;
    s.alpha = a;
    return s;
}
`;

export async function createStreet(sc: StageContext): Promise<Stage> {
	const { scene, geometry, materials, textures, quality, post, time } = sc.ctx;
	const layout = await sc.layout();
	const budgetFor = () => (sc.lite ? LITE_BUDGET : BUDGET[quality.preset]);
	let budget = budgetFor();
	const built = budget;
	const rand = mulberry32(0x57ee7);
	/** Runs when the stage shows, after its pipelines are built. */
	const reveal: (() => void)[] = [];
	const hidden = <T extends { setVisible(on: boolean): void }>(o: T): T => {
		o.setVisible(false);
		reveal.push(() => o.setVisible(true));
		return o;
	};
	const batch = (mesh: MeshGeometry, rows: number, options: InstanceOptions) => {
		const b = scene.createInstances(mesh, rows, options);
		b.setActiveCount(0);
		reveal.push(() => b.setActiveCount(rows));
		return b;
	};
	const faceZ = (side: number) => STREET.z + side * STREET.facade;
	/** One unit box that the pavements, the decals and the signs' backs share, each row scaled. */
	const cube = geometry.box({ width: 1, height: 1, depth: 1 });
	const len = STREET.x1 - STREET.x0 + 20;
	const midX = (STREET.x0 + STREET.x1) / 2;

	// ---- The road and the pavements -------------------------------------------------------------
	const wet = createWetSurface(sc.ctx, { coverage: 0.42, softness: 0.08, rippleSize: 0.8, rippleRate: 0.9, darken: 0.55, wetRoughness: 0.03, rippleStrength: 0.28 });
	const road = materials.shader({
		wgsl: roadWgsl,
		color: '#ffffff',
		uniforms: { ...wet.uniforms, street: [STREET.z, ROAD_HALF, GRATE[0], GRATE[1]] },
		textures: { wetMirror: wet.textures.wetMirror },
	});
	hidden(
		scene.createMesh({
			name: 'street-road',
			mesh: geometry.plane({ width: len, height: ROAD_HALF * 2 + 0.2, widthSegments: 1, heightSegments: 1 }),
			material: road,
			position: [midX, 0.04, STREET.z],
			rotation: flat(0),
			receiveShadows: true,
		}),
	);
	// Pavements, one slab of curb each side of every block, broken where the side streets cross.
	const blocks: number[] = [];
	for (let x = STREET.x0; x < STREET.x1; x += CELL) blocks.push(x);
	const walkDepth = STREET.facade - ROAD_HALF;
	const walks = batch(cube, blocks.length * 2, { material: road, receiveShadows: true });
	blocks.forEach((x, i) => {
		for (const side of [-1, 1]) {
			const row = i * 2 + (side > 0 ? 1 : 0);
			walks.positions.set([x + CELL / 2, 0.08, STREET.z + side * (ROAD_HALF + walkDepth / 2)], row * 3);
			walks.scales.set([CELL - ROAD_HALF * 2, 0.16, walkDepth], row * 3);
		}
	});
	walks.markDirty();

	// ---- Decals: crossings, road words, puddles and posters ----------------------------------------
	const crossings = materials.decal({ map: stripeTexture(textures), roughness: 0.22, uvTransform: { repeat: [1, 3], offset: [0, 0], rotation: 0 } });
	const xs: number[] = [];
	for (let x = STREET.x0 + CELL; x < STREET.x1; x += CELL) xs.push(x - ROAD_HALF - 2.2, x + ROAD_HALF + 2.2);
	const zebra = batch(cube, xs.length, { material: crossings });
	xs.forEach((x, i) => {
		zebra.positions.set([x, 0.05, STREET.z], i * 3);
		zebra.rotations.set(flat(0), i * 4);
		zebra.scales.set([3, ROAD_HALF * 2 - 0.4, 0.6], i * 3);
	});
	zebra.markDirty();
	const slow = materials.decal({ map: roadWordTexture(textures, 'SLOW'), roughness: 0.25 });
	const words = batch(cube, 6, { material: slow });
	for (let i = 0; i < 6; i++) {
		const dir = i % 2 ? -1 : 1;
		const x = STREET.x0 + 30 + i * 44;
		words.positions.set([x, 0.05, STREET.z - dir * 2.9], i * 3);
		words.rotations.set(flat(dir > 0 ? -Math.PI / 2 : Math.PI / 2), i * 4);
		words.scales.set([2.2, 6.6, 0.6], i * 3);
	}
	words.markDirty();
	const puddleCount = 14;
	const puddles = batch(cube, puddleCount, {
		material: materials.decal({ map: puddleTexture(textures), color: '#101116', roughness: 0.04, edgeFade: 0.3 }),
	});
	for (let i = 0; i < puddleCount; i++) {
		const side = i % 2 ? 1 : -1;
		const s = 1.2 + rand() * 2;
		puddles.positions.set([STREET.x0 + 15 + rand() * (len - 40), 0.16, STREET.z + side * (ROAD_HALF + 0.6 + rand() * (walkDepth - 1.4))], i * 3);
		puddles.rotations.set(flat(rand() * Math.PI), i * 4);
		puddles.scales.set([s * 1.6, s, 0.5], i * 3);
	}
	puddles.markDirty();
	// Posters on the piers between the shop fronts, a few of each kind.
	for (let k = 0; k < POSTER_KINDS; k++) {
		const kind = materials.decal({ map: posterTexture(textures, k, k + 1), roughness: 0.55 });
		const bills = batch(cube, 4, { material: kind });
		for (let i = 0; i < 4; i++) {
			const side = i % 2 ? 1 : -1;
			const pier = Math.round((STREET.x0 + 20 + rand() * (len - 50)) / SHOP_CELL) * SHOP_CELL;
			bills.positions.set([pier + (rand() - 0.5) * 0.6, 2.2 + rand() * 0.4, faceZ(side)], i * 3);
			bills.rotations.set(yaw(side > 0 ? Math.PI : 0), i * 4);
			bills.scales.set([1.1, 1.55, 0.8], i * 3);
		}
		bills.markDirty();
	}

	// ---- The signs -----------------------------------------------------------------------------------
	const atlas = signAtlas(textures, SIGNS);
	const signGlow = materials.shader({ wgsl: signWgsl, color: '#ffffff', uniforms: { glow: 6, time: 0 }, textures: { glyphs: atlas.texture } });
	const rowsOf: number[][] = [];
	let signRows = 0;
	for (const s of SIGNS) {
		rowsOf.push(s.blade ? [signRows, signRows + 1] : [signRows]);
		signRows += s.blade ? 2 : 1;
	}
	const faces = batch(geometry.plane({ width: 1, height: 1 }), signRows, { material: signGlow, colors: true, values: true });
	const enamel = materials.standard({ color: '#0b0a10', metalness: 0.6, roughness: 0.45 });
	const backs = batch(cube, SIGNS.length, { material: enamel, castShadows: true, receiveShadows: true });
	const signColor = new Int8Array(SIGNS.length);
	/** Each sign's area light, once the budget gives it one. */
	const signLight: (Light | null)[] = SIGNS.map(() => null);
	const signAt = SIGNS.map((s) => [s.x, s.y, STREET.z + s.side * (STREET.facade - (s.blade ? 1.6 : 0.2))] as const);
	SIGNS.forEach((s, i) => {
		const [x, y, z] = signAt[i];
		backs.positions.set([x, y, z], i * 3);
		if (s.blade) {
			backs.rotations.set(yaw(Math.PI / 2), i * 4);
			backs.scales.set([s.w + 0.3, s.h + 0.3, 0.25], i * 3);
			rowsOf[i].forEach((row, k) => {
				const out = k === 0 ? 1 : -1;
				faces.positions.set([x + out * 0.14, y, z], row * 3);
				faces.rotations.set(yaw((out * Math.PI) / 2), row * 4);
			});
		} else {
			backs.rotations.set(yaw(s.side > 0 ? Math.PI : 0), i * 4);
			backs.scales.set([s.w + 0.3, s.h + 0.3, 0.25], i * 3);
			faces.positions.set([x, y, z - s.side * 0.14], rowsOf[i][0] * 3);
			faces.rotations.set(yaw(s.side > 0 ? Math.PI : 0), rowsOf[i][0] * 4);
		}
		for (const row of rowsOf[i]) {
			faces.scales.set([s.w, s.h, 1], row * 3);
			(faces.values as Float32Array).set(atlas.rects.subarray(i * 4, i * 4 + 4), row * 4);
		}
		signColor[i] = s.c;
		paintSign(i);
	});
	faces.markDirty();
	backs.markDirty();

	function paintSign(i: number) {
		const c = NEON_LINEAR[signColor[i]];
		const colors = faces.colors as Float32Array;
		for (const row of rowsOf[i]) {
			colors.set(c, row * 4);
			colors[row * 4 + 3] = (i * 0.137) % 0.45;
			faces.markDirty(row, 1);
		}
		signLight[i]?.setColor(c);
	}

	// ---- Neon: area lights for the signs and tubes over the shop fronts ------------------------------
	// Every candidate gets a priority, its distance from the stop's view, and the budget takes the
	// nearest. The engine shades the brightest of them for their distance up to the preset's cap.
	interface Neon {
		at: readonly [number, number, number];
		make(): Light;
	}
	const neon: Neon[] = [];
	SIGNS.forEach((s, i) => {
		const [x, y, z] = signAt[i];
		neon.push({
			at: signAt[i],
			make: () =>
				s.blade
					? scene.createTubeLight({ position: [x, y, z], direction: [0, 1, 0], length: s.h * 0.85, radius: 0.12, range: 16, color: NEON_LINEAR[s.c], intensity: 0 })
					: scene.createRectAreaLight({ position: [x, y, z - s.side * 0.3], direction: [0, 0, -s.side], width: s.w, height: s.h, range: 18, color: NEON_LINEAR[s.c], intensity: 0 }),
		});
	});
	// Tubes along the fascias of some shops, above their windows.
	const strips: { x: number; z: number; length: number; c: number }[] = [];
	for (let cell = Math.ceil(STREET.x0 / SHOP_CELL); cell * SHOP_CELL < STREET.x1 - SHOP_CELL; cell++) {
		for (const side of [-1, 1]) {
			if (rand() < 0.45) continue;
			const length = 3.5 + rand() * 4;
			strips.push({ x: (cell + 0.5) * SHOP_CELL + (rand() - 0.5) * 2, z: faceZ(side) - side * 0.3, length, c: Math.floor(rand() * NEON.length) });
		}
	}
	const tubeMesh = geometry.cylinder({ radiusTop: 0.05, radiusBottom: 0.05, height: 1, radialSegments: 8 });
	const tubes = batch(tubeMesh, strips.length, { material: materials.shader({ wgsl: glowWgsl, uniforms: { glow: 8 } }), colors: true });
	strips.forEach((t, i) => {
		tubes.positions.set([t.x, 4.15, t.z], i * 3);
		tubes.rotations.set([0, 0, Math.SQRT1_2, Math.SQRT1_2], i * 4);
		tubes.scales.set([1, t.length, 1], i * 3);
		(tubes.colors as Float32Array).set([...NEON_LINEAR[t.c], 1], i * 4);
		neon.push({
			at: [t.x, 4.15, t.z],
			make: () => scene.createTubeLight({ position: [t.x, 4.15, t.z], direction: [1, 0, 0], length: t.length, radius: 0.05, range: 9, color: NEON_LINEAR[t.c], intensity: 0 }),
		});
	});
	tubes.markDirty();
	const near = (a: readonly number[]) => Math.hypot(a[0] - VIEW_AT[0], a[1] - VIEW_AT[1], a[2] - VIEW_AT[2]);
	const order = neon.map((_, i) => i).sort((a, b) => near(neon[a].at) - near(neon[b].at));
	const areaLights: { light: Light; strength: number }[] = [];
	for (const i of order.slice(0, budget.areaLights)) {
		const light = hidden(neon[i].make());
		if (i < SIGNS.length) signLight[i] = light;
		// A sign's tube carries more light than a thin fascia tube.
		areaLights.push({ light, strength: i < SIGNS.length ? (SIGNS[i].blade ? 60 : 22) : 90 });
	}

	// ---- Street lamps --------------------------------------------------------------------------------
	const lampX: number[] = [];
	for (let x = STREET.x0 + 12; x < STREET.x1; x += LAMP_STEP) lampX.push(x);
	const lampCount = lampX.length * 2;
	const steel = materials.standard({ color: '#1c1b22', metalness: 0.8, roughness: 0.4 });
	const poles = batch(geometry.cylinder({ radiusTop: 0.1, radiusBottom: 0.14, height: LAMP_Y, radialSegments: 10 }), lampCount, { material: steel, castShadows: true, receiveShadows: true });
	const heads = batch(geometry.box({ width: 0.5, height: 0.22, depth: 1.4 }), lampCount, { material: steel, castShadows: true });
	const lampGlass = materials.shader({ wgsl: glowWgsl, uniforms: { glow: 30 } });
	const bulbs = batch(geometry.box({ width: 0.4, height: 0.04, depth: 1.1 }), lampCount, { material: lampGlass, colors: true });
	const lamps: (SpotLight | null)[] = [];
	const lampTint = linear('#ffc98a');
	lampX.forEach((x, k) => {
		for (const side of [-1, 1]) {
			const i = k * 2 + (side > 0 ? 1 : 0);
			const z = STREET.z + side * 6.7;
			const hz = z - side * 0.6;
			poles.positions.set([x, LAMP_Y / 2, z], i * 3);
			heads.positions.set([x, LAMP_Y, hz], i * 3);
			bulbs.positions.set([x, LAMP_Y - 0.12, hz], i * 3);
			(bulbs.colors as Float32Array).set([...lampTint, 1], i * 4);
			// The light scene lights every third lamp post; the others keep their glowing bulb.
			lamps.push(
				sc.lite && k % 3 !== 0
					? null
					: hidden(
							scene.createSpotLight({
								position: [x, LAMP_Y - 0.2, hz],
								direction: [0, -1, -side * 0.22],
								angle: 0.85,
								penumbra: 0.6,
								range: 20,
								color: lampTint,
								intensity: 0,
							}),
						),
			);
		}
	});
	poles.markDirty();
	heads.markDirty();
	bulbs.markDirty();
	const lampOrder = lamps
		.flatMap((light, i) => (light ? [i] : []))
		.sort((p, q) => Math.abs(lampX[p >> 1]! - VIEW_AT[0] - 20) - Math.abs(lampX[q >> 1]! - VIEW_AT[0] - 20));
	/** Gives the budget's shadows to the lamps nearest the stop's view. */
	const shadowLamps = () => lampOrder.forEach((i, k) => lamps[i]?.setCastShadows(k < budget.lampShadows));
	shadowLamps();
	// Cones of lit rain, drawn only where the preset has no volumetric mist.
	const coneMaterial = materials.shader({
		wgsl: coneWgsl,
		uniforms: { on: 0, top: LAMP_Y - 0.1 },
		alphaMode: 'blend',
		blending: 'additive',
		depthWrite: false,
		doubleSided: true,
		forceSinglePass: true,
		contactShadows: false,
	});
	const cones = scene.createInstances(geometry.cone({ radius: 3.2, height: LAMP_Y - 0.2, radialSegments: 24, openEnded: true }), lampCount, { material: coneMaterial });
	cones.setCastShadows(false);
	cones.setActiveCount(0);
	lampX.forEach((x, k) => {
		for (const side of [-1, 1]) {
			const i = k * 2 + (side > 0 ? 1 : 0);
			cones.positions.set([x, (LAMP_Y - 0.2) / 2, STREET.z + side * 6.1], i * 3);
		}
	});
	cones.markDirty();

	// ---- Awnings over the shop fronts -------------------------------------------------------------------
	const awnColors = ['#5a1830', '#123d48', '#2c1d5c', '#4a2a10'].map((hex) => linear(hex));
	const awnSpots: number[][] = [];
	for (let x = STREET.x0 + 14; x < STREET.x1 - 6 && awnSpots.length < 24; x += 25)
		for (const side of [-1, 1]) if (awnSpots.length < 24) awnSpots.push([x + 6, side, 5 + (Math.abs(x * 7.3) % 4)]);
	const awnings = batch(geometry.box({ width: 1, height: 0.12, depth: 2.2 }), awnSpots.length, {
		material: materials.standard({ color: '#ffffff', roughness: 0.6 }),
		colors: true,
		castShadows: true,
		receiveShadows: true,
	});
	awnSpots.forEach(([x, side, w], i) => {
		awnings.positions.set([x, 3.7, STREET.z + side * (STREET.facade - 1.1)], i * 3);
		const a = side * 0.09;
		awnings.rotations.set([Math.sin(a), 0, 0, Math.cos(a)], i * 4);
		awnings.scales.set([w, 1, 1], i * 3);
		(awnings.colors as Float32Array).set([...awnColors[i % awnColors.length], 1], i * 4);
	});
	awnings.markDirty();

	// ---- Shop and window lights ----------------------------------------------------------------------
	// The street's buildings come from the city's layout. The front rows stand at the pavement's edge.
	const b = layout.buildings;
	const fronts: number[] = [];
	for (let i = layout.streetStart; i < layout.count; i++) {
		const dz = Math.abs(b[i * 6 + 1] - STREET.z);
		if (Math.abs(dz - b[i * 6 + 3] / 2 - STREET.facade) < 0.5) fronts.push(i);
	}
	const frontAt = (x: number, side: number) => {
		for (const i of fronts) if (Math.sign(b[i * 6 + 1] - STREET.z) === side && Math.abs(x - b[i * 6]) < b[i * 6 + 2] / 2) return i;
		return -1;
	};
	const SHOP_TINTS = ['#ffd2a0', '#ffe8c8', '#bcd6ff', '#ffb8e0', '#c8ffe0'].map((hex) => linear(hex));
	const shopLights: PointLight[] = [];
	for (let cell = Math.floor(STREET.x0 / SHOP_CELL); cell * SHOP_CELL < STREET.x1; cell++) {
		for (const side of [-1, 1]) {
			const cx = (cell + 0.5) * SHOP_CELL;
			if (cx < STREET.x0 || cx > STREET.x1 || frontAt(cx, side) < 0) continue;
			const tint = SHOP_TINTS[Math.floor(rand() * SHOP_TINTS.length)];
			for (let k = 0; k < budget.shopLights; k++) {
				const x = budget.shopLights === 1 ? cx : cx + (k - 0.5) * SHOP_CELL * 0.45;
				shopLights.push(hidden(scene.createPointLight({ position: [x, 2.3, faceZ(side) - side * 0.8], range: 8, color: tint, intensity: 0 })));
			}
		}
	}
	const WINDOW_TINTS = ['#ffa24d', '#ffa24d', '#ffbf80', '#9fbcff', '#b9a6ff'].map((hex) => linear(hex));
	const windowSpots: number[][] = [];
	for (const i of fronts) {
		const side = Math.sign(b[i * 6 + 1] - STREET.z);
		const floors = Math.floor((b[i * 6 + 4] - SHOP_TOP) / FLOOR_H);
		const x0 = b[i * 6] - b[i * 6 + 2] / 2;
		const x1 = b[i * 6] + b[i * 6 + 2] / 2;
		for (let bay = Math.ceil(x0 / BAY); (bay + 1) * BAY <= x1; bay++)
			for (let f = 0; f < floors; f++) windowSpots.push([(bay + 0.5) * BAY, SHOP_TOP + f * FLOOR_H + 1.6, side, rand()]);
	}
	// The windows nearest the stop's view take the budget first, so the lights show where they count.
	windowSpots.sort((p, q) => Math.abs(p[0] - VIEW_AT[0] - 40) + p[1] * 0.5 + p[3] * 60 - (Math.abs(q[0] - VIEW_AT[0] - 40) + q[1] * 0.5 + q[3] * 60));
	const windowLights: PointLight[] = [];
	for (const [x, y, side] of windowSpots.slice(0, budget.windowLights))
		windowLights.push(
			hidden(scene.createPointLight({ position: [x, y, faceZ(side) - side * 0.5], range: 5, color: WINDOW_TINTS[Math.floor(rand() * WINDOW_TINTS.length)], intensity: 0 })),
		);

	// ---- The cars' head and tail lights -----------------------------------------------------------------
	const head = linear('#fff1dc');
	const tail = linear('#ff2a1a');
	const carHeads: SpotLight[] = [];
	const carTails: PointLight[] = [];
	for (let k = 0; k < budget.carLights; k++) {
		carHeads.push(hidden(scene.createSpotLight({ position: [0, -20, 0], direction: [1, -0.1, 0], angle: 0.42, penumbra: 0.7, range: 34, color: head, intensity: 0, dynamic: true })));
		carTails.push(hidden(scene.createPointLight({ position: [0, -20, 0], range: 6, color: tail, intensity: 0, dynamic: true })));
	}
	/** The car each light pair follows, as lane * 65536 + index, or -1. */
	const carOf = new Int32Array(budget.carLights).fill(-1);
	const wanted = new Int32Array(budget.carLights);
	const wantedD = new Float32Array(budget.carLights);

	// ---- Rain, splashes and steam --------------------------------------------------------------------------
	const rain = createRain(sc.ctx, { streaks: budget.streaks, color: [0.42, 0.48, 0.62] });
	rain.setVisible(false);
	const splashes = await createSplashes(sc.ctx, { position: [VIEW_AT[0] + 25, 0.06, STREET.z], size: [70, 0.05, ROAD_HALF * 2], rate: 0, intensity: 0.5 });
	const steam = await createParticles(sc.ctx, {
		...particleTextures.smoke(textures),
		blending: 'normal',
		position: [GRATE[0], 0.2, GRATE[1]],
		shape: { type: 'box', size: [2.6, 0.05, 2.6] },
		direction: [0, 1, 0],
		spread: 0.3,
		speed: [0.7, 1.5],
		drag: 0.35,
		wind: [0.7, 0.15, 0.1],
		turbulence: 0.6,
		lifetime: [3.5, 6],
		rate: 0,
		size: [0.9, 1.8],
		sizeOverLife: [0.5, 1.3, 2.8],
		colors: ['#b8c4d2', '#7b8594'],
		alphaOverLife: [0, 0.2, 0.1, 0],
		prewarm: true,
	});

	// ---- Taps: rays of light -----------------------------------------------------------------------------
	const bursts = createBursts(sc.ctx);
	const hits: RaycastHit[] = [];
	for (let i = 0; i < 8; i++) hits.push({ object: null, instance: -1, point: [0, 0, 0], normal: [0, 0, 0], distance: 0, triangle: -1 });
	const rayOptions = { maxDistance: 400 };
	const warm = color.fromHex(new Float32Array(3), '#ffd38f');
	const cool = color.fromHex(new Float32Array(3), '#cfe6ff');
	const out = new Float32Array(3);
	const carAt = (key: number, into: Float32Array) => {
		const lane = streetTraffic.lanes[key >> 16];
		const i = key & 0xffff;
		if (!lane || i >= lane.count) return false;
		const x = laneCarX(lane, i, trafficClock.t);
		if (x < STREET.x0 - CAR_MARGIN * 2 || x > STREET.x1 + CAR_MARGIN * 2) return false;
		into[0] = x;
		into[1] = 1;
		into[2] = lane.z;
		return true;
	};

	// ---- State -------------------------------------------------------------------------------------------------
	let rainClock = 0;
	let rainNow = 1;
	let ssrOn = false;
	let litAt = -1;
	let fallAt = -1;
	const wetLook = { rain: 1 };
	const ssr = { maxDistance: 70, thickness: 0.8, maxRoughness: 0.5, intensity: 1 };
	const ssrLook = { ssr };
	const ssrOff = { ssr: false as const };

	// A lighter preset during play hides the lights past its budget; the stage keeps what it built.
	let shown = false;
	const fit = () => {
		budget = budgetFor();
		if (!shown) return;
		areaLights.forEach((a, i) => a.light.setVisible(i < budget.areaLights));
		windowLights.forEach((l, i) => l.setVisible(i < budget.windowLights));
		shadowLamps();
	};
	quality.onChange(fit);

	const stage: Stage = {
		name: 'street',
		show() {
			for (const r of reveal) r();
			shown = true;
			fit();
		},
		update(frame: Frame) {
			const p = frame.presence[STOP.street];
			const day = frame.day;
			const lamp = 1 - smooth(0.12, 0.62, day);
			const eye = frame.eye;
			// How near the camera is to the street, so far views skip the per-car work.
			const dx = Math.max(STREET.x0 - eye[0], 0, eye[0] - STREET.x1);
			const nearStreet = 1 - smooth(260, 480, Math.hypot(dx, eye[1], eye[2] - STREET.z));

			// The rain swells and eases while the visitor stays, and stops away from the stop.
			if (p > 0.5 && !frame.reducedMotion) rainClock += frame.dt;
			else if (p < 0.05) rainClock = 0;
			const swell = frame.reducedMotion ? 0.8 : 0.6 + 0.4 * Math.cos((rainClock * Math.PI * 2) / 9);
			rainNow += (swell - rainNow) * (frame.reducedMotion ? 1 : Math.min(1, frame.dt * 0.8));
			const fall = p * rainNow * lerp(1, 0.5, day) * Math.min(1, budget.streaks / built.streaks);
			rain.setVisible(fall > 0.01 && !frame.reducedMotion);
			// The add-on's setters make an object each call, so they run only on a visible change.
			if (Math.abs(fall - fallAt) > 0.005) {
				fallAt = fall;
				rain.setStrength(fall);
			}
			// Under reduced motion no new drops splash and no new steam rises.
			const moving = frame.reducedMotion ? 0 : 1;
			splashes.setRate(budget.splashes * fall * moving);
			steam.rate = budget.steam * smooth(0.05, 0.6, p) * moving;
			const soaked = Math.max(0.45, rainNow * lerp(1, 0.7, day));
			if (Math.abs(soaked - wetLook.rain) > 0.01) {
				wetLook.rain = soaked;
				wet.set(wetLook);
			}
			wet.update(road, frame.t);

			// The neon comes up at night; by day it barely shows against the light. The still lights
			// change only while the day turns.
			signGlow.setUniform('time', frame.t);
			if (Math.abs(lamp - litAt) > 1e-4) {
				litAt = lamp;
				signGlow.setUniform('glow', 6 * lerp(0.02, 1, lamp));
				for (const a of areaLights) a.light.setIntensity(a.strength * lerp(0.03, 1, lamp));
				lampGlass.setUniform('glow', 30 * lerp(0.02, 1, lamp));
				for (const l of lamps) l?.setIntensity(1500 * lamp);
				for (const l of shopLights) l.setIntensity(70 * lerp(0.15, 1, lamp));
				for (const l of windowLights) l.setIntensity(18 * lamp);
			}
			coneMaterial.setUniform('on', budget.cones ? (0.4 + 0.6 * Math.max(0.2, rainNow)) * lamp : 0);
			cones.setActiveCount(budget.cones && lamp > 0.01 ? lampCount : 0);

			// Screen-space reflections on the wet road while the street is on screen. The post
			// settings are the sketch's, so they go back off as the visitor leaves.
			if (p > 0.02) {
				ssr.intensity = smooth(0.02, 0.5, p);
				post.set(ssrLook);
				ssrOn = true;
			} else if (ssrOn) {
				post.set(ssrOff);
				ssrOn = false;
			}

			moveCarLights(frame, nearStreet, lamp);
			bursts.update(time.now, day, carAt);
		},
		lateUpdate() {
			rain.follow(sc.camera);
			splashes.update();
			steam.update();
		},
		tap(origin, direction, frame) {
			if (frame.presence[STOP.street] < 0.5) return false;
			let best = Infinity;
			let kind = -1;
			let pick = -1;
			// A car in the street's lanes.
			for (let l = 0; l < streetTraffic.lanes.length; l++) {
				const lane = streetTraffic.lanes[l];
				for (let i = 0; i < lane.count; i++) {
					const x = laneCarX(lane, i, trafficClock.t);
					if (x < STREET.x0 - CAR_MARGIN || x > STREET.x1 + CAR_MARGIN) continue;
					const d = rayBox(origin, direction, x - CAR_HALF, CAR_LOW, lane.z - CAR_SIDE, x + CAR_HALF, CAR_HIGH, lane.z + CAR_SIDE);
					if (d < best) {
						best = d;
						kind = CAR;
						pick = (l << 16) | i;
					}
				}
			}
			// A sign, the nearest one the ray meets.
			const n = scene.raycastAll(origin, direction, rayOptions, hits);
			for (let h = 0; h < n; h++) {
				const hit = hits[h];
				if (hit.distance >= best) break;
				const sign = hit.object === backs ? hit.instance : hit.object === faces ? rowSign(hit.instance) : -1;
				if (sign >= 0) {
					best = hit.distance;
					kind = 2;
					pick = sign;
					break;
				}
			}
			// A window on one of the street's two walls, where a building stands that tall.
			for (const side of [-1, 1]) {
				if (Math.abs(direction[2]) < 1e-6) continue;
				const k = (faceZ(side) - origin[2]) / direction[2];
				if (k <= 0 || k >= best) continue;
				const x = origin[0] + direction[0] * k;
				const y = origin[1] + direction[1] * k;
				if (x < STREET.x0 || x > STREET.x1 || y < 0.5) continue;
				const row = frontAt(x, side);
				if (row < 0 || y > b[row * 6 + 4]) continue;
				best = k;
				kind = WINDOW;
				pick = side;
				out[0] = y < SHOP_TOP ? x : (Math.floor(x / BAY) + 0.5) * BAY;
				out[1] = y < SHOP_TOP ? 2.4 : SHOP_TOP + Math.floor((y - SHOP_TOP) / FLOOR_H) * FLOOR_H + 1.6;
			}
			if (kind === 2) {
				signColor[pick] = (signColor[pick] + 1) % NEON.length;
				paintSign(pick);
			} else if (kind === CAR) {
				if (carAt(pick, out)) bursts.spawn(CAR, out[0], 1, out[2], null, cool, pick);
			} else if (kind === WINDOW) {
				const side = pick;
				const x = out[0];
				const y = out[1];
				out[0] = 0;
				out[1] = -0.18;
				out[2] = -side;
				bursts.spawn(WINDOW, x, y, faceZ(side) - side * 0.25, out, warm, -1);
			}
			return kind >= 0;
		},
	};

	/** The sign that a row of the sign faces belongs to. */
	function rowSign(row: number) {
		for (let i = 0; i < rowsOf.length; i++) if (rowsOf[i].includes(row)) return i;
		return -1;
	}

	/**
	 * Gives the cars nearest the camera real head and tail lights. A light keeps its car while the
	 * car stays among the nearest, and fades with the car's distance, so no light jumps.
	 */
	function moveCarLights(frame: Frame, nearStreet: number, lamp: number) {
		const pool = Math.min(carHeads.length, budget.carLights);
		const eye = frame.eye;
		const reach = budget.carReach;
		let found = 0;
		if (nearStreet > 0) {
			for (let l = 0; l < streetTraffic.lanes.length; l++) {
				const lane = streetTraffic.lanes[l];
				for (let i = 0; i < lane.count; i++) {
					const x = laneCarX(lane, i, trafficClock.t);
					if (x < STREET.x0 - CAR_MARGIN || x > STREET.x1 + CAR_MARGIN) continue;
					const d = Math.hypot(x - eye[0], eye[1], lane.z - eye[2]);
					if (d > reach) continue;
					// Keep the nearest cars, sorted by distance.
					let at = Math.min(found, pool);
					while (at > 0 && wantedD[at - 1] > d) {
						if (at < pool) {
							wanted[at] = wanted[at - 1];
							wantedD[at] = wantedD[at - 1];
						}
						at--;
					}
					if (at < pool) {
						wanted[at] = (l << 16) | i;
						wantedD[at] = d;
						if (found < pool) found++;
					}
				}
			}
		}
		// Lights whose car is still wanted keep it; the others take the wanted cars left over.
		for (let k = 0; k < pool; k++) {
			let still = false;
			for (let w = 0; w < found; w++) if (wanted[w] === carOf[k]) still = true;
			if (!still) carOf[k] = -1;
		}
		for (let w = 0; w < found; w++) {
			let held = false;
			for (let k = 0; k < pool; k++) if (carOf[k] === wanted[w]) held = true;
			if (held) continue;
			for (let k = 0; k < pool; k++)
				if (carOf[k] < 0) {
					carOf[k] = wanted[w];
					break;
				}
		}
		const glow = lerp(0.35, 1, lamp) * nearStreet;
		for (let k = 0; k < pool; k++) {
			const key = carOf[k];
			if (key < 0) {
				carHeads[k].setIntensity(0);
				carTails[k].setIntensity(0);
				continue;
			}
			const lane = streetTraffic.lanes[key >> 16];
			const x = laneCarX(lane, key & 0xffff, trafficClock.t);
			const d = Math.hypot(x - eye[0], eye[1], lane.z - eye[2]);
			const fade = glow * (1 - smooth(reach * 0.7, reach, d)) * smooth(STREET.x0 - CAR_MARGIN, STREET.x0, x) * (1 - smooth(STREET.x1, STREET.x1 + CAR_MARGIN, x));
			carHeads[k].setPosition(x + lane.dir * (CAR_HALF + 0.05), 0.72, lane.z);
			carHeads[k].setDirection(lane.dir, -0.09, 0);
			carHeads[k].setIntensity(1200 * fade);
			carTails[k].setPosition(x - lane.dir * (CAR_HALF + 0.15), 0.8, lane.z);
			carTails[k].setIntensity(30 * fade);
		}
		for (let k = pool; k < carHeads.length; k++) {
			carHeads[k].setIntensity(0);
			carTails[k].setIntensity(0);
		}
	}

	return stage;
}

/** A colour's linear components, from its sRGB hex. */
function linear(hex: string): [number, number, number] {
	return color.fromHex([0, 0, 0] as [number, number, number], hex);
}

/** A quaternion that lays a box flat, its z axis up, then turns it about the world's up by `a`. */
function flat(a: number): [number, number, number, number] {
	const c = Math.cos(a / 2);
	const s = Math.sin(a / 2);
	return [-c * Math.SQRT1_2, s * Math.SQRT1_2, s * Math.SQRT1_2, c * Math.SQRT1_2];
}

/** A quaternion that turns about the world's up by `a`. */
function yaw(a: number): [number, number, number, number] {
	return [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
}

/** Where a ray first meets an axis-aligned box, or Infinity. */
function rayBox(o: Float32Array, d: Float32Array, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
	let near = 0;
	let far = Infinity;
	for (let a = 0; a < 3; a++) {
		const lo = a === 0 ? x0 : a === 1 ? y0 : z0;
		const hi = a === 0 ? x1 : a === 1 ? y1 : z1;
		if (Math.abs(d[a]) < 1e-9) {
			if (o[a] < lo || o[a] > hi) return Infinity;
			continue;
		}
		let t0 = (lo - o[a]) / d[a];
		let t1 = (hi - o[a]) / d[a];
		if (t0 > t1) [t0, t1] = [t1, t0];
		near = Math.max(near, t0);
		far = Math.min(far, t1);
		if (near > far) return Infinity;
	}
	return near;
}
