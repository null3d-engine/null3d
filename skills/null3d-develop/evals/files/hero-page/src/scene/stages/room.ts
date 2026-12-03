// The presets stop: one lit apartment high in a slim tower, where every setting that a quality
// preset changes shows. Light through half-open blinds falls in shafts through a haze (volumetric
// fog). The furniture throws the window's shadows (sun shadows), and the desk lamp throws its own
// (point light shadows). The corners and the gap under the sofa darken (ambient occlusion and
// contact shadows), and the red sofa tints the wall and the floor (screen-space bounce light). The
// polished floor reflects the room (screen-space reflections, over the room's reflection probe).
// A neon sign and a screen across the street glow (bloom), the blinds' thin slats show the edge
// smoothing, and clouds drift past the window. By day the low sun lights the room; at night the
// lamp, the sign and the city do.
import type { FogOptions, Material, MeshGeometry, Object3D, PostSettings } from '@null3d/engine';
import type { Frame, Stage, StageContext } from '../stage.ts';
import { STOP } from '../stops.ts';
import { smooth } from '../../lib/util.ts';
import { ROOM } from '../world.ts';

/** The room's inside, in metres from the middle of its floor: x runs east, z south. */
const W = 6; // half the width, from the west window to the east glass
const D = 3.5; // half the depth, from the back wall to the south glass
const H = 3.2; // floor to ceiling
/** The tower's floor plan reaches north of the room, and its floors above and below it. */
const TOWER_NORTH = -12.5;
const TOWER_TOP = 17.6;
/**
 * The west wall's three tall windows, which the blinds cover from `BLIND_LOW` up. The piers
 * between them part the low sun into three beams.
 */
const WIN = { z0: -2.9, z1: 3.0, y0: 0.45, y1: 2.75 } as const;
const PIER = 0.55;
const PANES: readonly (readonly [number, number])[] = [0, 1, 2].map((k) => {
	const w = (WIN.z1 - WIN.z0 - 2 * PIER) / 3;
	const z0 = WIN.z0 + k * (w + PIER);
	return [z0, z0 + w] as const;
});
const BLIND_LOW = 1.55;
const SLAT_STEP = 0.05;
const SLAT_DEPTH = 0.052;
const SLAT_THICK = 0.003;
const SLAT_TILT = -0.42; // radians: each slat's room-side edge dips, so the sun slips between them
/**
 * The building across the street, in the world, whose screen faces the window. It stands just
 * south of the low sun's line to the window, so it never shades the room at the stop's hour.
 */
const SCREEN_BLOCK = { x: 211, z: 108, half: 7, height: 158 } as const;
const SCREEN = { y0: 147, y1: 154, width: 11 } as const;

/** The desk lamp's light, by day and at night. */
const LAMP = { day: 0.6, night: 9 } as const;
/** The fog that lights up in the room: how much light it scatters, and its density. */
const HAZE = { density: 0.014, intensity: 3.2, anisotropy: 0.7, distance: 16, sunGlow: 0.7, height: 0.8, falloff: 0.9 } as const;
/**
 * Where the city's haze clears on the move into the room, as the stop's presence. The room's own
 * haze is dense enough to veil the whole city, so it thickens only as the camera crosses the
 * glass into the room, over this depth inside the room's walls, in metres.
 */
const CLEAR = [0.8, 0.88] as const;
const INSIDE = [-0.4, 0.4] as const;

const FACADE_WGSL = /* wgsl */ `
#import null3d::noise::{random3}

struct Uniforms { night: f32 }

// A curtain wall of glass in a frame of mullions and floor bands, from the world position, so
// every block shares one grid. At night some windows glow.
fn surface(input: SurfaceInput) -> Surface {
	var s = defaultSurface(input);
	let n = input.normal;
	let p = input.worldPosition;
	let side = step(0.5, abs(n.x));
	let along = mix(p.x, p.z, side);
	let fx = fract(along / 1.6);
	let fy = fract(p.y / 3.6);
	let wide = fwidth(along / 1.6) + fwidth(p.y / 3.6);
	let soft = clamp(wide * 2.0, 0.0, 0.5);
	let inX = smoothstep(0.0, 0.07 + soft, fx) * (1.0 - smoothstep(0.93 - soft, 1.0, fx));
	let inY = smoothstep(0.0, 0.16 + soft, fy) * (1.0 - smoothstep(0.96 - soft, 1.0, fy));
	let roof = step(0.5, abs(n.y));
	let glass = inX * inY * (1.0 - roof);
	let cell = vec3f(floor(along / 1.6), floor(p.y / 3.6), floor(n.x * 2.0 + n.z * 3.0));
	let r = random3(cell);
	s.baseColor = mix(s.baseColor, vec3f(0.035, 0.05, 0.07) * (0.7 + 0.6 * r), glass);
	s.metalness = mix(s.metalness, 0.9, glass);
	s.roughness = mix(s.roughness, 0.07 + 0.08 * r, glass);
	let lit = step(0.6, r) * glass * material.night;
	let warm = mix(vec3f(1.0, 0.62, 0.32), vec3f(0.75, 0.85, 1.0), step(0.85, r));
	s.emissive += warm * lit * (1.2 + 1.6 * fract(r * 7.31));
	return s;
}`;

const SCREEN_WGSL = /* wgsl */ `
struct Uniforms { phase: f32, glow: f32 }

// Slow bands of colour drift across the screen, as on a city's advertising screens.
fn surface(input: SurfaceInput) -> Surface {
	var s = defaultSurface(input);
	let uv = input.uv;
	let t = material.phase;
	let w = 0.5 + 0.5 * sin(uv.x * 7.0 + t * 0.9 + sin(uv.y * 4.0 - t * 0.6) * 1.6);
	let v = 0.5 + 0.5 * sin(uv.y * 6.0 - t * 0.7 + uv.x * 2.5);
	var c = mix(vec3f(1.0, 0.12, 0.5), vec3f(0.08, 0.6, 1.0), w);
	c = mix(c, vec3f(1.0, 0.7, 0.18), smoothstep(0.72, 1.0, v));
	let edge = smoothstep(0.0, 0.02, uv.x) * smoothstep(0.0, 0.02, 1.0 - uv.x) * smoothstep(0.0, 0.03, uv.y) * smoothstep(0.0, 0.03, 1.0 - uv.y);
	s.baseColor = vec3f(0.01);
	s.emissive = c * material.glow * edge;
	return s;
}`;

type V3 = readonly [number, number, number];

export async function createRoom(sc: StageContext): Promise<Stage> {
	const { scene, geometry, materials, post, quality, page } = sc.ctx;
	const sun = sc.sun;
	const root = scene.createGroup({ name: 'room-site' });
	root.setVisible(false);
	// The room's own group: its origin is the middle of the apartment's floor.
	const room = scene.createGroup({ name: 'room', parent: root, position: [ROOM.x, ROOM.floor, ROOM.z] });

	// ---- Materials ---------------------------------------------------------------------------------
	const facade = materials.shader({ color: '#5d6170', roughness: 0.75, metalness: 0.2, uniforms: { night: 0 }, wgsl: FACADE_WGSL });
	const plaster = materials.standard({ color: '#e8e2d8', roughness: 0.92 });
	const ceiling = materials.standard({ color: '#f1ede6', roughness: 0.95 });
	const floorMat = materials.standard({ color: '#3b2a20', roughness: 0.1, metalness: 0 });
	const sofaMat = materials.standard({ color: '#b3161f', roughness: 0.82, sheenColor: '#ff5a64', sheenRoughness: 0.55 });
	const wood = materials.standard({ color: '#7a5536', roughness: 0.42 });
	const black = materials.standard({ color: '#18181c', roughness: 0.35, metalness: 1 });
	const slat = materials.standard({ color: '#ebe8e2', roughness: 0.42, metalness: 0.15 });
	const rug = materials.standard({ color: '#7d7a83', roughness: 1 });
	const globeGlass = materials.standard({ color: '#f2e4c8', roughness: 0.3, emissive: '#ffcf8a', emissiveIntensity: 0 });
	const leaf = materials.standard({ color: '#2f5b2c', roughness: 0.65 });
	const pot = materials.standard({ color: '#cfc8bd', roughness: 0.8 });
	const paper = materials.standard({ color: '#d9cdb5', roughness: 0.85 });
	const bookA = materials.standard({ color: '#2d4a73', roughness: 0.7 });
	const bookB = materials.standard({ color: '#c49a3a', roughness: 0.7 });
	const neonPink = materials.standard({ color: '#140008', emissive: '#ff2d95', emissiveIntensity: 7, roughness: 0.3 });
	const neonCyan = materials.standard({ color: '#001014', emissive: '#2de1ff', emissiveIntensity: 6, roughness: 0.3 });
	const glass = materials.standard({ color: '#dfe9f2', roughness: 0.04, alphaMode: 'blend', opacity: 0.1, doubleSided: true });
	const steel = materials.standard({ color: '#2a2b31', roughness: 0.4, metalness: 0.9 });
	const screen = materials.shader({ color: '#000000', roughness: 0.35, uniforms: { phase: 0, glow: 5 }, wgsl: SCREEN_WGSL });

	// ---- Shapes --------------------------------------------------------------------------------------
	const unitBox = geometry.box({ width: 1, height: 1, depth: 1 });
	const unitCylinder = geometry.cylinder({ radiusTop: 1, radiusBottom: 1, height: 1, radialSegments: 20 });
	const unitSphere = geometry.sphere({ radius: 1, widthSegments: 20, heightSegments: 14 });

	/** A box from its least corner to its greatest, in the parent's space. */
	function block(min: V3, max: V3, material: Material, parent: Object3D = room, cast = true) {
		return scene.createMesh({
			mesh: unitBox,
			material,
			parent,
			position: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
			scale: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
			castShadows: cast,
			receiveShadows: true,
		});
	}
	/** A round rod or tube from `a` to `b`. */
	function rod(a: V3, b: V3, radius: number, material: Material, parent: Object3D = room) {
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const dz = b[2] - a[2];
		const len = Math.hypot(dx, dy, dz);
		return scene.createMesh({
			mesh: unitCylinder,
			material,
			parent,
			position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
			rotation: turnUpTo(dx / len, dy / len, dz / len),
			scale: [radius, len, radius],
			castShadows: true,
			receiveShadows: true,
		});
	}
	function ball(at: V3, radius: V3, material: Material, parent: Object3D = room) {
		return scene.createMesh({ mesh: unitSphere, material, parent, position: at, scale: radius, castShadows: true, receiveShadows: true });
	}

	// ---- The tower ---------------------------------------------------------------------------------
	// The floors below and above the apartment, and the rest of its own floor to the north.
	block([-W, -ROOM.floor, TOWER_NORTH], [W, -0.05, D], facade);
	block([-W, H, TOWER_NORTH], [W, TOWER_TOP, D], facade);
	block([-W, 0, TOWER_NORTH], [W, H, -D - 0.2], facade);
	block([-W - 0.3, TOWER_TOP, TOWER_NORTH - 0.3], [W + 0.3, TOWER_TOP + 1.2, D + 0.3], steel);
	// The west wall, round its windows, each with its pane and the rail that stops its blind.
	const wx0 = -W - 0.15;
	const wx1 = -W + 0.12;
	block([wx0, 0, -D], [wx1, WIN.y0, D], plaster);
	block([wx0, WIN.y1, -D], [wx1, H, D], plaster);
	block([wx0, WIN.y0, -D], [wx1, WIN.y1, WIN.z0], plaster);
	block([wx0, WIN.y0, WIN.z1], [wx1, WIN.y1, D], plaster);
	// A deep canopy shades the tops of the windows outside.
	block([wx0 - 1.3, WIN.y1 + 0.05, -D - 0.3], [wx0, WIN.y1 + 0.35, D + 0.3], steel);
	// The back wall, the floor, the ceiling and the skirting.
	block([-W, 0, -D - 0.2], [W, H, -D], plaster);
	block([-W, -0.05, -D], [W, 0, D], floorMat, room, false);
	block([-W, H - 0.02, -D], [W, H, D], ceiling, room, false);
	// The glass on the east and south sides, with slim mullions.
	const pane = (min: V3, max: V3) => block(min, max, glass, room, false);
	pane([W - 0.01, 0, -D], [W + 0.01, H, D]);
	pane([-W, 0, D - 0.01], [W, H, D + 0.01]);
	for (let k = 0; k < PANES.length; k++) {
		const [z0, z1] = PANES[k];
		if (k > 0) block([wx0, WIN.y0, PANES[k - 1][1]], [wx1, WIN.y1, z0], plaster);
		pane([wx0 + 0.05, WIN.y0, z0], [wx0 + 0.07, WIN.y1, z1]);
		block([wx0, BLIND_LOW - 0.07, z0], [wx0 + 0.1, BLIND_LOW - 0.03, z1], steel);
		block([-W + 0.08, WIN.y1 - 0.06, z0], [-W + 0.16, WIN.y1, z1], slat);
	}
	for (const x of [-W, -2, 2, W]) block([x - 0.04, 0, D - 0.04], [x + 0.04, H, D + 0.04], steel);
	for (const z of [-D, 0, D]) block([W - 0.04, 0, z - 0.04], [W + 0.04, H, z + 0.04], steel);
	block([-W, -0.3, D - 0.06], [W, 0.02, D + 0.06], steel);
	block([W - 0.06, -0.3, -D], [W + 0.06, 0.02, D], steel);

	// ---- The blinds ------------------------------------------------------------------------------
	// One mesh of every slat, so the sun can fit a shadow map of its own to them: their thin
	// stripes stay sharp across the room.
	const blinds = scene.createMesh({
		name: 'blinds',
		mesh: slatMesh(geometry),
		material: slat,
		parent: room,
		castShadows: true,
		receiveShadows: true,
	});

	// ---- The living corner ---------------------------------------------------------------------------
	block([-3.75, 0.008, -2.7], [0.1, 0.018, 0.9], rug, room, false);
	// The sofa sits with its back to the window, in the sun.
	const sx0 = -3.15;
	const sx1 = -2.18;
	const sz0 = -2.3;
	const sz1 = 0.05;
	for (const [x, z] of [
		[sx0 + 0.08, sz0 + 0.08],
		[sx1 - 0.08, sz0 + 0.08],
		[sx0 + 0.08, sz1 - 0.08],
		[sx1 - 0.08, sz1 - 0.08],
	] as const)
		rod([x, 0, z], [x, 0.13, z], 0.025, black);
	block([sx0, 0.13, sz0], [sx1, 0.4, sz1], sofaMat);
	block([sx0, 0.4, sz0], [sx0 + 0.24, 0.92, sz1], sofaMat);
	block([sx0, 0.4, sz0], [sx1, 0.64, sz0 + 0.2], sofaMat);
	block([sx0, 0.4, sz1 - 0.2], [sx1, 0.64, sz1], sofaMat);
	block([sx0 + 0.24, 0.4, sz0 + 0.22], [sx1 - 0.02, 0.53, -1.13], sofaMat);
	block([sx0 + 0.24, 0.4, -1.11], [sx1 - 0.02, 0.53, sz1 - 0.22], sofaMat);
	ball([sx0 + 0.36, 0.66, sz0 + 0.42], [0.09, 0.2, 0.2], paper);
	// The coffee table, with a bowl and a book.
	block([-1.55, 0.38, -1.55], [-0.65, 0.42, -0.45], wood);
	for (const [x, z] of [
		[-1.5, -1.5],
		[-0.7, -1.5],
		[-1.5, -0.5],
		[-0.7, -0.5],
	] as const)
		rod([x, 0, z], [x, 0.38, z], 0.018, black);
	ball([-1.2, 0.46, -1.05], [0.13, 0.05, 0.13], pot);
	block([-0.98, 0.42, -0.8], [-0.74, 0.45, -0.6], bookB);

	// ---- The desk, its lamp and its chair ---------------------------------------------------------
	const dx0 = 0.95;
	const dx1 = 3.05;
	const dz0 = -D + 0.02;
	const dz1 = -D + 0.72;
	block([dx0, 0.72, dz0], [dx1, 0.76, dz1], wood);
	for (const x of [dx0 + 0.05, dx1 - 0.05]) block([x - 0.02, 0, dz0 + 0.04], [x + 0.02, 0.72, dz1 - 0.04], black);
	block([1.15, 0.76, -3.3], [1.42, 0.86, -2.96], bookA);
	block([1.17, 0.86, -3.28], [1.4, 0.93, -2.99], bookB);
	block([1.19, 0.93, -3.26], [1.38, 0.98, -3.02], bookA);
	rod([1.85, 0.76, -3.1], [1.85, 0.86, -3.1], 0.055, pot);
	ball([1.85, 0.98, -3.1], [0.11, 0.14, 0.11], leaf);
	ball([1.8, 1.08, -3.06], [0.06, 0.1, 0.07], leaf);
	// The lamp: a glass globe on a stem, with its light inside, so what stands round it on the
	// desk throws the lamp's shadows.
	const globe: V3 = [2.45, 1.12, -3.05];
	rod([globe[0], 0.76, globe[2]], [globe[0], 0.78, globe[2]], 0.08, black);
	rod([globe[0], 0.78, globe[2]], [globe[0], globe[1] - 0.1, globe[2]], 0.012, black);
	scene.createMesh({ mesh: unitSphere, material: globeGlass, parent: room, position: globe, scale: [0.11, 0.11, 0.11] });
	block([2.85, 0.76, -3.3], [2.88, 1.06, -3.0], bookA);
	rod([2.0, 0.76, -2.92], [2.0, 0.88, -2.92], 0.035, black);
	const lamp = scene.createPointLight({
		parent: room,
		position: globe,
		color: '#ffc98a',
		intensity: LAMP.night,
		range: 4,
		castShadows: true,
		shadow: { bias: 0.02, normalBias: 0.02 },
	});
	// The chair, pulled out from the desk.
	block([1.7, 0.44, -2.55], [2.25, 0.48, -2.05], wood);
	block([1.7, 0.48, -2.08], [2.25, 0.92, -2.04], wood);
	for (const [x, z] of [
		[1.73, -2.52],
		[2.22, -2.52],
		[1.73, -2.08],
		[2.22, -2.08],
	] as const)
		rod([x, 0, z], [x, 0.44, z], 0.015, black);

	// ---- The neon sign -----------------------------------------------------------------------------
	// The logo's cube as lines of light on the back wall, with a wave of a second colour beneath.
	const sign: V3 = [-1.1, 1.95, -D + 0.06];
	const r = 0.36;
	const hex: V3[] = [];
	for (let k = 0; k < 6; k++) {
		const a = Math.PI / 2 + (k * Math.PI) / 3;
		hex.push([sign[0] + r * Math.cos(a), sign[1] + r * Math.sin(a), sign[2]]);
	}
	for (let k = 0; k < 6; k++) rod(hex[k], hex[(k + 1) % 6], 0.011, neonPink);
	for (const k of [1, 3, 5]) rod(sign, hex[k], 0.011, neonPink);
	for (let k = 0; k < 14; k++) {
		const x0 = sign[0] - 0.62 + (k * 1.24) / 14;
		const x1 = sign[0] - 0.62 + ((k + 1) * 1.24) / 14;
		const y = (x: number) => sign[1] - 0.58 + 0.05 * Math.sin((x - sign[0]) * 11);
		rod([x0, y(x0), sign[2]], [x1, y(x1), sign[2]], 0.009, neonCyan);
	}
	scene.createPointLight({ parent: room, position: [sign[0], sign[1], sign[2] + 0.35], color: '#ff4fa8', intensity: 0.5, range: 2.5 });

	// ---- The plant in the corner -------------------------------------------------------------------
	rod([5.25, 0, -2.85], [5.25, 0.45, -2.85], 0.2, pot);
	for (let k = 0; k < 7; k++) {
		const a = k * 2.4;
		const lift = 0.7 + (k % 3) * 0.28;
		ball([5.25 + 0.2 * Math.cos(a), lift, -2.85 + 0.2 * Math.sin(a)], [0.09, 0.32, 0.09], leaf);
	}

	// ---- Across the street: a block with a screen on the face that looks at the window -------------
	const site = scene.createGroup({ name: 'room-street', parent: root });
	const sb = SCREEN_BLOCK;
	const face = sb.x + sb.half;
	block([sb.x - sb.half, 0, sb.z - sb.half], [face, sb.height, sb.z + sb.half], facade, site);
	block([face, SCREEN.y0 - 0.4, sb.z - SCREEN.width / 2 - 0.3], [face + 0.5, SCREEN.y1 + 0.4, sb.z + SCREEN.width / 2 + 0.3], steel, site);
	scene.createMesh({
		mesh: geometry.plane({ width: SCREEN.width, height: SCREEN.y1 - SCREEN.y0 }),
		material: screen,
		parent: site,
		position: [face + 0.52, (SCREEN.y0 + SCREEN.y1) / 2, sb.z],
		rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
		receiveShadows: false,
	});

	// ---- The room's light ----------------------------------------------------------------------------
	// The city's glow through the window at night.
	const cityGlow = scene.createRectAreaLight({
		parent: room,
		position: [-W + 0.2, (WIN.y0 + WIN.y1) / 2, (WIN.z0 + WIN.z1) / 2],
		rotation: [0, -Math.SQRT1_2, 0, Math.SQRT1_2],
		width: WIN.z1 - WIN.z0,
		height: WIN.y1 - WIN.y0,
		range: 9,
		color: '#8a7dff',
		intensity: 0,
	});
	// The room's own reflections and soft light, in place of the sky's.
	const probe = scene.createReflectionProbe({
		box: { min: [ROOM.x - W, ROOM.floor, ROOM.z - D], max: [ROOM.x + W, ROOM.floor + H, ROOM.z + D] },
		position: [ROOM.x + 0.5, ROOM.floor + 1.4, ROOM.z + 0.3],
		blend: 0.2,
	});

	// ---- What the stop changes in the shared look --------------------------------------------------
	const baseFog: FogOptions = { ...sc.fog };
	const volume = { intensity: 0, anisotropy: HAZE.anisotropy, distance: HAZE.distance };
	// The room's haze lies low, as dust in still air does: it thins toward the ceiling, which keeps
	// the fog's coarse sunlight off the ceiling.
	const roomFog: FogOptions = {
		color: sc.fog.color,
		curve: 'linear',
		near: 80,
		far: 3200,
		density: 0,
		height: ROOM.floor + HAZE.height,
		heightFalloff: HAZE.falloff,
		sunGlow: 0,
		background: 0.3,
		volumetric: volume,
	};
	const clearing: FogOptions = { ...sc.fog };
	const ao = { radius: 0.55, intensity: 0, thickness: 0.6 };
	const ssr = { intensity: 0, maxDistance: 12, thickness: 0.25, maxRoughness: 0.4 };
	const bloom = { intensity: 0, threshold: 5, knee: 2 };
	const looks: PostSettings = { ao, ssr, bloom };
	const offLooks: PostSettings = { ao: false, ssr: false, bloom: false };
	let owning = false;
	let heroOnBlinds = false;
	let phase = 0;
	let capturedDay = -1;
	let arrived = false;

	function tellPage() {
		page.post('room', { preset: quality.preset, lowest: quality.governor.lowest });
	}
	quality.onChange(tellPage);

	const stage: Stage = {
		name: 'room',
		show() {
			root.setVisible(true);
			probe.capture();
			tellPage();
		},
		update(frame: Frame) {
			const p = frame.presence[STOP.presets];
			const night = 1 - frame.day;
			facade.setUniform('night', night);
			if (!frame.reducedMotion) phase += frame.dt;
			screen.setUniform('phase', phase);
			screen.setUniform('glow', 1.6 + 3.4 * night);
			lamp.setIntensity(LAMP.day + (LAMP.night - LAMP.day) * night);
			globeGlass.setUniform('emissiveIntensity', 0.4 + 1.6 * night);
			cityGlow.setIntensity(1.2 * night);

			// The sun fits its sharp shadow map to the blinds while the room is near, and drops it when
			// the visitor leaves, so other stops' shadow tiles keep their own size.
			const near = p > 0;
			if (near !== heroOnBlinds) {
				heroOnBlinds = near;
				sun.setHeroShadow(near ? blinds : null);
			}

			// The probe captures the room again once the camera has arrived, and after a flip of the
			// colour mode has settled, so its light matches the hour the stop shows.
			if (p > 0.98 && !arrived) {
				arrived = true;
				capturedDay = -1;
			} else if (p < 0.5) arrived = false;
			const settled = frame.day === 0 || frame.day === 1;
			if (arrived && settled && frame.day !== capturedDay) {
				capturedDay = frame.day;
				probe.capture();
			}

			if (near) {
				owning = true;
				// The city's haze clears first, then the room's haze thickens as the camera comes in,
				// so the fog never jumps.
				if (p < CLEAR[1]) {
					clearing.density = (baseFog.density ?? 0) * (1 - smooth(CLEAR[0], CLEAR[1], p));
					scene.setFog(clearing);
				} else {
					const k = smooth(INSIDE[0], INSIDE[1], depthInside(frame.eye));
					roomFog.density = HAZE.density * k;
					// Its far edge starts past the camera's far plane, so the sky takes none of it at first.
					roomFog.near = 80 + 10000 * (1 - k);
					roomFog.far = 3200 + 20000 * (1 - k);
					roomFog.sunGlow = HAZE.sunGlow * k;
					roomFog.heightFalloff = HAZE.falloff * k;
					volume.intensity = HAZE.intensity * k;
					scene.setFog(roomFog);
				}
				ao.intensity = p;
				ssr.intensity = p;
				bloom.intensity = 0.12 * p;
				post.set(looks);
			} else if (owning) {
				owning = false;
				scene.setFog(baseFog);
				post.set(offLooks);
			}
		},
	};
	return stage;
}

/** How deep a point stands inside the room's walls, floor and ceiling, in metres: below 0 outside. */
function depthInside(p: Float32Array): number {
	const x = p[0] - ROOM.x;
	const y = p[1] - ROOM.floor;
	const z = p[2] - ROOM.z;
	return Math.min(W - Math.abs(x), D - Math.abs(z), y, H - y);
}

/** The rotation that turns +Y to the unit direction (x, y, z), as a quaternion. */
function turnUpTo(x: number, y: number, z: number): [number, number, number, number] {
	if (y < -0.9999) return [1, 0, 0, 0];
	const qx = z;
	const qz = -x;
	const qw = 1 + y;
	const len = Math.hypot(qx, qz, qw);
	return [qx / len, 0, qz / len, qw / len];
}

/** Every slat of the blinds as one mesh: thin boxes along the window, each tilted about its length. */
function slatMesh(geometry: StageContext['ctx']['geometry']): MeshGeometry {
	const rows = Math.floor((WIN.y1 - 0.08 - BLIND_LOW) / SLAT_STEP) + 1;
	const count = rows * PANES.length;
	const positions = new Float32Array(count * 24 * 3);
	const normals = new Float32Array(count * 24 * 3);
	const indices = new Uint32Array(count * 36);
	const c = Math.cos(SLAT_TILT);
	const s = Math.sin(SLAT_TILT);
	const x = -W + 0.1;
	// Each face as its normal and one axis across it; the other axis is their cross product, so
	// the corners run counter-clockwise seen from outside.
	const faces = [
		[1, 0, 0, 0, 1, 0],
		[-1, 0, 0, 0, 0, 1],
		[0, 1, 0, 0, 0, 1],
		[0, -1, 0, 1, 0, 0],
		[0, 0, 1, 1, 0, 0],
		[0, 0, -1, 0, 1, 0],
	];
	const corners = [
		[-1, -1],
		[1, -1],
		[1, 1],
		[-1, 1],
	];
	let v = 0;
	let i = 0;
	for (let k = 0; k < count; k++) {
		const y = BLIND_LOW + (k % rows) * SLAT_STEP;
		const [z0, z1] = PANES[Math.floor(k / rows)];
		const half = [SLAT_DEPTH / 2, SLAT_THICK / 2, (z1 - z0 - 0.02) / 2];
		const cz = (z0 + z1) / 2;
		for (const [nx, ny, nz, ux, uy, uz] of faces) {
			const wx = ny * uz - nz * uy;
			const wy = nz * ux - nx * uz;
			const wz = nx * uy - ny * ux;
			const base = v;
			for (const [a, b] of corners) {
				// A corner in the slat's own frame, then tilted about its length and moved into place.
				const lx = (nx + a * ux + b * wx) * half[0];
				const ly = (ny + a * uy + b * wy) * half[1];
				const lz = (nz + a * uz + b * wz) * half[2];
				positions[v * 3] = x + lx * c - ly * s;
				positions[v * 3 + 1] = y + lx * s + ly * c;
				positions[v * 3 + 2] = cz + lz;
				normals[v * 3] = nx * c - ny * s;
				normals[v * 3 + 1] = nx * s + ny * c;
				normals[v * 3 + 2] = nz;
				v++;
			}
			indices.set([base, base + 1, base + 2, base, base + 2, base + 3], i);
			i += 6;
		}
	}
	return geometry.fromArrays({ positions, normals, indices });
}
