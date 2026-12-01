// The hero stop: the logo cube on a turntable, in a glass crown at the top of the city's tallest
// tower. The cube is eight bevelled blocks with grooves between them, in a coat of clear lacquer
// over an iridescent film. The crown's glass bends and splits the light. A soft box lights the
// cube, and a spot light gives it a crisp shadow of its own. A tap on the cube opens it round its
// glowing heart; another puts it back.
//
// The first frame draws a plain version, so a phone builds few pipelines before the visitor sees
// anything: plain materials that share one feature set, and two directional lights that stand in
// for the studio's lights. Right after the first frame, the rich parts build hidden and warm up.
// Then the plain materials give way to rich ones whose layers start at nothing, and the layers,
// the glass and the studio's lights rise while the stand-ins fade, so the swap reads as the light
// settling.
import { color, type Light, type Material, type Mesh, type MeshGeometry, type PointLight, type RaycastHit, type StandardValues } from '@null3d/engine';
import { smooth } from '../../lib/util.ts';
import type { Frame, Stage, StageContext, StageFactory } from '../stage.ts';
import { STOP } from '../stops.ts';
import {
	CROWN_H,
	CROWN_R,
	CROWN_R_TOP,
	FLARE_Y,
	FLOOR,
	generateHeart,
	generateShell,
	LIFT,
	OFF,
	PLATTER,
	SC,
	type ShellData,
	TOWER_R,
	cubeletSign,
} from '../world.ts';

const SPIN = 0.3; // the turntable's speed, radians per second
const INNER_R = 30; // the crown's solid floor; glass beyond it
/** The shell's grid per face at each preset: finer on the presets that draw more. */
const SHELL_GRID = { low: 12, medium: 18, high: 24, ultra: 32 } as const;
/** The tone weights pick these colours: top faces, the x sides, the z sides and the grooves. */
const TONES = ['#9a8cff', '#3a2ba8', '#5b45e0', '#e2dbff'] as const;
/** The lacquer's colours, which the cube pours from one to the next. */
const PAINTS = ['#ffffff', '#ffd9f4', '#d9fff6'] as const;
const PAINT_SECONDS = 8;
/** How far each block moves out from the heart when the cube opens, in metres. */
const OPEN_REACH = 6;
/** The surfaces that the plain and the rich materials share. */
const LACQUER = { roughness: 0.32, metalness: 0.15, iridescence: 0.55 } as const;
const FLOOR_LOOK = { color: '#14121c', roughness: 0.18, metalness: 0.2 } as const;
const PLATTER_LOOK = { color: '#2a2833', roughness: 0.3, metalness: 0.9, anisotropy: 0.7 } as const;
const GLASS_IOR = 1.52;
const GLASS_DISPERSION = 0.6;
/** The studio's lights at full strength: the soft box, the tube and the key spot. */
const STUDIO_INTENSITY = [40, 40, 9000] as const;
/** The stand-in lights' strength, in lux: near the light that the studio gives the cube. */
const KEY_FILL = 2.4;
const RIM_FILL = 0.5;
/** The rim's tube: its radius in metres and its sides. */
const RIM_TUBE = 0.5;
const RIM_SIDES = 8;
/** How long the rich look takes to come in, in seconds. */
const FADE_SECONDS = 1.6;

type StandardMaterial = Material<StandardValues>;

export interface Hero {
	readonly stage: Stage;
	/** Builds the rich parts hidden, as the first step after the first frame. */
	readonly enrich: StageFactory;
	/** How far the rich look has come in, from 0 until its parts show to 1. */
	readonly richness: number;
}

/** The parts that the rich step builds, which the hero's frame fades in. */
interface Rich {
	lacquer: StandardMaterial;
	floor: StandardMaterial;
	platter: StandardMaterial;
	glass: StandardMaterial;
	heart: Mesh;
	heartLight: PointLight;
	studio: Light[];
}

export async function createHero(sc: StageContext): Promise<Hero> {
	const { scene, geometry, materials, quality } = sc.ctx;
	const low = quality.preset === 'low';
	const studio = scene.createGroup({ name: 'studio', position: [0, FLOOR, 0] });

	// ---- The first frame's plain parts ---------------------------------------------------------
	// Every plain part has the cube's vertex format and a material with vertex colours, shadows and
	// no layer, so the whole first frame draws with one pipeline, and casts its shadows with one
	// more. The floor, the platter and the cube take their rich materials later.
	const plain = (look: { color: string; roughness: number; metalness: number }) =>
		materials.standard({ vertexColors: true, color: look.color, roughness: look.roughness, metalness: look.metalness });
	const concrete = plain({ color: '#3b3a46', roughness: 0.8, metalness: 0.1 });
	const solid = { castShadows: true, receiveShadows: true } as const;
	scene.createMesh({ name: 'tower', mesh: lathe(geometry, frustum(TOWER_R, TOWER_R * 1.25, FLARE_Y, false), 48), material: concrete, position: [0, FLARE_Y / 2, 0], ...solid });
	const flareH = FLOOR - FLARE_Y;
	scene.createMesh({ name: 'flare', mesh: lathe(geometry, frustum(CROWN_R, TOWER_R, flareH, false), 64), material: concrete, position: [0, FLARE_Y + flareH / 2, 0], ...solid });
	const floorMesh = lathe(geometry, [[[CROWN_R, 0, 0, 1], [0, 0, 0, 1]]], 96);
	const floor = scene.createMesh({ name: 'floor', mesh: floorMesh, material: plain(FLOOR_LOOK), parent: studio, receiveShadows: true });
	const tube: ProfilePoint[] = [];
	for (let k = 0; k <= RIM_SIDES; k++) {
		const a = (k / RIM_SIDES) * Math.PI * 2;
		tube.push([CROWN_R_TOP + RIM_TUBE * Math.cos(a), RIM_TUBE * Math.sin(a), Math.cos(a), Math.sin(a)]);
	}
	scene.createMesh({ name: 'rim', mesh: lathe(geometry, [tube], 128), material: plain({ color: '#c9c6d6', roughness: 0.25, metalness: 1 }), parent: studio, position: [0, CROWN_H, 0], receiveShadows: true });
	scene.createMesh({
		name: 'inner-floor',
		mesh: lathe(geometry, frustum(INNER_R, INNER_R, 0.6, true), 96),
		material: plain({ color: '#22202c', roughness: 0.5, metalness: 0.3 }),
		parent: studio,
		position: [0, 0.3, 0],
		receiveShadows: true,
	});

	// ---- The turntable and the cube -------------------------------------------------------------
	const turntable = scene.createGroup({ name: 'turntable', parent: studio, position: [0, 0.6, 0], dynamic: true });
	const platterR = PLATTER.radius * SC;
	const platterH = PLATTER.top * SC;
	const platterAt = [0, platterH / 2, 0] as const;
	const platter = scene.createMesh({
		name: 'platter',
		mesh: lathe(geometry, frustum(platterR, platterR * 1.04, platterH, true), 96),
		material: plain(PLATTER_LOOK),
		parent: turntable,
		position: platterAt,
		...solid,
	});

	// The plain lacquer has the rich one's colour and surface, without its layers.
	const plainLacquer = materials.standard({ vertexColors: true, color: PAINTS[0], roughness: LACQUER.roughness, metalness: LACQUER.metalness });
	const cube = scene.createGroup({ name: 'cube', parent: turntable, position: [0, LIFT * SC, 0], scale: [SC, SC, SC], dynamic: true });
	const grid = SHELL_GRID[quality.preset];
	const shell = await generateShell(grid);
	const blockGeometry = splitShell(geometry, shell, grid);
	const blocks: Mesh[] = [];
	for (let k = 0; k < 8; k++) {
		blocks.push(
			scene.createMesh({
				name: `block-${k}`,
				mesh: blockGeometry[k],
				material: plainLacquer,
				parent: cube,
				position: [cubeletSign(k, 0) * OFF, cubeletSign(k, 1) * OFF, cubeletSign(k, 2) * OFF],
				dynamic: true,
				castShadows: true,
				receiveShadows: true,
			}),
		);
	}

	// ---- The light -------------------------------------------------------------------------------
	// The rig follows the camera's bearing, so the cube always has its key light from the viewer's
	// left. Until the studio's lights are built, two directional lights stand in for them: a warm
	// key from the soft box's side and a cool rim from behind. They need no pipeline of their own.
	const rig = scene.createGroup({ name: 'rig', parent: studio, dynamic: true });
	const keyFill = scene.createDirectionalLight({ parent: rig, direction: [0.45, -0.8, -0.45], color: '#fff2e6', intensity: KEY_FILL });
	const rimFill = scene.createDirectionalLight({ parent: rig, direction: [-24, -10, 30], color: '#8fa8ff', intensity: RIM_FILL });
	sc.sun.setShadow({ contactDistance: 0.4 });

	// ---- State -------------------------------------------------------------------------------------
	let rich: Rich | null = null;
	let fadeTime = 0; // from 0 when the rich parts show to 1 once they have come in
	let richness = 0;
	let open = false;
	let opening = 0; // eased, from 0 shut to 1 open
	let angle = 0;
	let paint = 0;
	const paintColor: [number, number, number] = [0, 0, 0];
	const fromColor = new Float32Array(3);
	const toColor = new Float32Array(3);
	const glassLook = { ior: 1, dispersion: 0 };
	const tappable = new Set<object>(blocks);

	/** Sets the rich layers, the glass and the lights, and the stand-ins, for a share from 0 to 1. */
	function applyRichness(parts: Rich, k: number) {
		parts.lacquer.setUniform('clearcoat', k);
		if (!low) parts.lacquer.setUniform('iridescence', k * LACQUER.iridescence);
		parts.floor.setUniform('clearcoat', k);
		parts.platter.setUniform('anisotropy', k * PLATTER_LOOK.anisotropy);
		glassLook.ior = 1 + (GLASS_IOR - 1) * k;
		glassLook.dispersion = low ? 0 : GLASS_DISPERSION * k;
		parts.glass.set(glassLook);
		for (let i = 0; i < parts.studio.length; i++) parts.studio[i].setIntensity(STUDIO_INTENSITY[i] * k);
		keyFill.setIntensity(KEY_FILL * (1 - k));
		rimFill.setIntensity(RIM_FILL * (1 - k));
		if (k >= 1) {
			keyFill.setVisible(false);
			rimFill.setVisible(false);
		}
	}

	/** Builds the rich parts hidden. The stage it returns swaps them in when the sketch shows it. */
	async function enrich(): Promise<Stage> {
		// The layers start at nothing, so the swap to these materials changes nothing on screen.
		const lacquer = materials.standard({
			vertexColors: true,
			color: PAINTS[0],
			roughness: LACQUER.roughness,
			metalness: LACQUER.metalness,
			clearcoat: 1,
			clearcoatRoughness: 0.06,
			// Phones keep the clear coat and leave out the film, which costs the most to shade.
			...(low ? {} : { iridescence: LACQUER.iridescence, iridescenceIor: 1.35, iridescenceThicknessRange: [180, 480] as [number, number] }),
		});
		const floorRich = materials.standard({ vertexColors: true, ...FLOOR_LOOK, clearcoat: 1, clearcoatRoughness: 0.05 });
		// The platter's brushed metal takes the direction of its highlight from the texture
		// coordinates of the engine's cylinder, so the rich platter is a mesh of its own.
		const platterRich = materials.standard({ ...PLATTER_LOOK });
		const brushed = scene.createMesh({
			name: 'platter-brushed',
			mesh: geometry.cylinder({ radiusTop: platterR, radiusBottom: platterR * 1.04, height: platterH, radialSegments: 96 }),
			material: platterRich,
			parent: turntable,
			position: platterAt,
			...solid,
		});
		brushed.setVisible(false);
		// Glass that bends the city behind it and splits white light into colours at its edges. It
		// starts with the index of air, which neither bends nor reflects, so it shows as nothing.
		const glass = materials.standard({ color: '#eef3ff', roughness: 0.04, transmission: 1, thickness: 0.6, ior: 1, dispersion: 0, doubleSided: true });
		const crown = scene.createMesh({
			name: 'crown',
			mesh: geometry.cylinder({ radiusTop: CROWN_R_TOP, radiusBottom: CROWN_R, height: CROWN_H, radialSegments: 96, openEnded: true }),
			material: glass,
			parent: studio,
			position: [0, CROWN_H / 2, 0],
		});
		crown.setVisible(false);

		// Hidden copies that give the warm-up the rich lacquer and floor on their meshes.
		const warmers = [
			scene.createMesh({ name: 'warm-lacquer', mesh: blockGeometry[0], material: lacquer, parent: cube, receiveShadows: true }),
			scene.createMesh({ name: 'warm-floor', mesh: floorMesh, material: floorRich, parent: studio, receiveShadows: true }),
		];
		for (const warmer of warmers) warmer.setVisible(false);

		// The heart: a sheet gyroid that glows inside the cube, seen when it opens.
		const heartData = await generateHeart(low ? 40 : 64);
		const heart = scene.createMesh({
			name: 'heart',
			mesh: geometry.fromArrays({
				positions: heartData.position,
				normals: { array: heartData.normal, normalized: true },
				indices: heartData.index,
			}),
			material: materials.standard({ color: '#1a0f3a', emissive: '#a48cff', emissiveIntensity: 6, roughness: 0.4, metalness: 0.2 }),
			parent: cube,
			dynamic: true,
			scale: [0.001, 0.001, 0.001],
		});
		heart.setVisible(false);
		const heartLight = scene.createPointLight({ parent: cube, color: '#9a7bff', intensity: 0, range: 40, decay: 2 });

		// The studio: a soft box high above the crown and to the side, out of the camera's view, a
		// cool tube behind, and a key spot from the soft box's side that gives the cube a crisp
		// shadow of its own. The spot takes one tile of the shared shadow atlas; a hero shadow would
		// size every tile of the atlas to its own large tile, which other stages' shadowed lamps then
		// pay for. They start dark, and rise as the stand-ins fade.
		const studioLights: Light[] = [
			scene.createRectAreaLight({ parent: rig, position: [-14, 80, 14], direction: [0.18, -0.97, -0.18], width: 24, height: 16, range: 160, color: '#fff2e6', intensity: 0 }),
			scene.createTubeLight({ parent: rig, position: [24, 14, -30], direction: [0, 1, 0], length: 22, radius: 0.12, range: 80, color: '#8fa8ff', intensity: 0 }),
			scene.createSpotLight({
				parent: rig,
				position: [-30, 42, 30],
				target: [0, 4, 0],
				angle: 0.42,
				penumbra: 0.6,
				range: 140,
				color: '#fff4ea',
				intensity: 0,
				castShadows: true,
				shadow: { bias: 0.02, normalBias: 0.03 },
			}),
		];

		const parts: Rich = { lacquer, floor: floorRich, platter: platterRich, glass, heart, heartLight, studio: studioLights };
		applyRichness(parts, 0);
		return {
			name: 'hero-rich',
			show() {
				for (const block of blocks) block.setMaterial(lacquer);
				floor.setMaterial(floorRich);
				platter.setVisible(false);
				brushed.setVisible(true);
				crown.setVisible(true);
				heart.setVisible(true);
				for (const warmer of warmers) warmer.destroy();
				tappable.add(heart);
				rich = parts;
			},
		};
	}

	const stage: Stage = {
		name: 'hero',
		show() {},
		update(frame: Frame) {
			const dt = frame.dt;
			// The rig turns to the camera's bearing round the cube.
			rig.setRotationEuler(0, Math.atan2(frame.eye[0], frame.eye[2]), 0);
			angle += SPIN * dt;
			turntable.setRotationEuler(0, angle, 0);

			// The rich look comes in over a moment once its parts show.
			if (rich && fadeTime < 1) {
				fadeTime = frame.reducedMotion ? 1 : Math.min(1, fadeTime + dt / FADE_SECONDS);
				richness = smooth(0, 1, fadeTime);
				applyRichness(rich, richness);
			}

			// The lacquer pours from one colour to the next.
			paint += dt / PAINT_SECONDS;
			const i = Math.floor(paint) % PAINTS.length;
			const mix = smooth(0.7, 1, paint % 1);
			color.fromHex(fromColor, PAINTS[i]);
			color.fromHex(toColor, PAINTS[(i + 1) % PAINTS.length]);
			for (let c = 0; c < 3; c++) paintColor[c] = fromColor[c] + (toColor[c] - fromColor[c]) * mix;
			(rich ? rich.lacquer : plainLacquer).setUniform('color', paintColor);

			// The blocks part round the heart, and close again when the visitor scrolls away.
			if (frame.presence[STOP.hero] < 0.05 && frame.presence[STOP.start] < 0.05) open = false;
			opening += ((open ? 1 : 0) - opening) * (frame.reducedMotion ? 1 : 1 - 0.02 ** dt);
			const part = smooth(0, 1, opening);
			for (let k = 0; k < 8; k++) {
				const out = OFF + (part * OPEN_REACH) / SC;
				blocks[k].setPosition(cubeletSign(k, 0) * out, cubeletSign(k, 1) * out, cubeletSign(k, 2) * out);
				blocks[k].setRotationEuler(part * 0.3 * cubeletSign(k, 2), part * 0.4 * cubeletSign(k, 0), 0);
			}
			if (rich) {
				const heartScale = 0.001 + part * 0.999;
				rich.heart.setScale(heartScale, heartScale, heartScale);
				rich.heart.setRotationEuler(frame.t * 0.13, frame.t * 0.21, 0);
				rich.heartLight.setIntensity(part * 900);
			}
		},
		tap(origin, direction) {
			// The cube opens only once its heart is built.
			if (!rich) return false;
			const hit = scene.raycast(origin, direction, RAY_OPTIONS, HIT);
			if (!hit || !HIT.object || !tappable.has(HIT.object)) return false;
			open = !open;
			return true;
		},
	};
	return {
		stage,
		enrich,
		get richness() {
			return richness;
		},
	};
}

/** A point of a lathe's profile: its radius and height, and its normal's radius and height parts. */
type ProfilePoint = readonly [number, number, number, number];

/** A frustum's side round the y axis, centred on its middle, with its top cap when `top` is true. */
function frustum(radiusTop: number, radiusBottom: number, height: number, top: boolean): ProfilePoint[][] {
	const slope = Math.hypot(height, radiusBottom - radiusTop);
	const nr = height / slope;
	const ny = (radiusBottom - radiusTop) / slope;
	const strips: ProfilePoint[][] = [
		[
			[radiusBottom, -height / 2, nr, ny],
			[radiusTop, height / 2, nr, ny],
		],
	];
	if (top)
		strips.push([
			[radiusTop, height / 2, 0, 1],
			[0, height / 2, 0, 1],
		]);
	return strips;
}

/**
 * Turns profile strips round the y axis into a mesh in the cube's vertex format: positions,
 * normals packed in 16-bit integers and white colours, with no texture coordinates. Each strip joins its points in order,
 * and strips meet at hard edges. Each quad faces the way its normals point.
 */
function lathe(geometry: StageContext['ctx']['geometry'], strips: readonly (readonly ProfilePoint[])[], segments: number): MeshGeometry {
	const ring = segments + 1;
	let rows = 0;
	let quads = 0;
	for (const strip of strips) {
		rows += strip.length;
		quads += (strip.length - 1) * segments;
	}
	const positions = new Float32Array(rows * ring * 3);
	const normals = new Float32Array(rows * ring * 3);
	const packed = new Int16Array(rows * ring * 3);
	const indices = new Uint32Array(quads * 6);
	let v = 0;
	let q = 0;
	for (const strip of strips) {
		const first = v;
		for (const [r, y, nr, ny] of strip)
			for (let s = 0; s <= segments; s++, v++) {
				const a = (s / segments) * Math.PI * 2;
				const c = Math.cos(a);
				const n = Math.sin(a);
				positions.set([r * c, y, r * n], v * 3);
				normals.set([nr * c, ny, nr * n], v * 3);
			}
		for (let j = 0; j < strip.length - 1; j++)
			for (let s = 0; s < segments; s++, q += 6) {
				const a = first + j * ring + s;
				const b = a + 1;
				const c = a + ring;
				const d = c + 1;
				// The face's normal from its widest corner, against the normals the quad gives.
				const wide = Math.max(strip[j][0], strip[j + 1][0]) === strip[j][0] ? [a, c, b] : [b, c, d];
				const flip = faceDot(positions, normals, wide[0], wide[1], wide[2]) < 0;
				indices.set(flip ? [a, b, c, b, d, c] : [a, c, b, b, c, d], q);
			}
	}
	for (let i = 0; i < normals.length; i++) packed[i] = Math.round(normals[i] * 32767);
	return geometry.fromArrays({
		positions,
		normals: { array: packed, normalized: true },
		colors: new Float32Array(rows * ring * 3).fill(1),
		indices,
	});
}

/** The dot product of the triangle's face normal, wound i, j, k, with the normal at i. */
function faceDot(p: Float32Array, n: Float32Array, i: number, j: number, k: number): number {
	const ux = p[j * 3] - p[i * 3];
	const uy = p[j * 3 + 1] - p[i * 3 + 1];
	const uz = p[j * 3 + 2] - p[i * 3 + 2];
	const vx = p[k * 3] - p[i * 3];
	const vy = p[k * 3 + 1] - p[i * 3 + 1];
	const vz = p[k * 3 + 2] - p[i * 3 + 2];
	return (uy * vz - uz * vy) * n[i * 3] + (uz * vx - ux * vz) * n[i * 3 + 1] + (ux * vy - uy * vx) * n[i * 3 + 2];
}

const RAY_OPTIONS = { maxDistance: 4000 };
const HIT: RaycastHit = { object: null, instance: -1, point: [0, 0, 0], normal: [0, 0, 0], distance: 0, triangle: -1 };

/**
 * Cuts the shell's arrays into its eight blocks, each centred on its own origin, with linear
 * colours from the tone weights.
 */
function splitShell(geometry: StageContext['ctx']['geometry'], shell: ShellData, n: number): MeshGeometry[] {
	const perFace = (n + 1) * (n + 1);
	const vertsPerBlock = 6 * perFace;
	const indicesPerBlock = 6 * n * n * 6;
	const tones = TONES.map((hex) => color.fromHex(new Float32Array(3), hex));
	const out: MeshGeometry[] = [];
	for (let k = 0; k < 8; k++) {
		const v0 = k * vertsPerBlock;
		const positions = shell.position.slice(v0 * 3, (v0 + vertsPerBlock) * 3);
		const centre = [cubeletSign(k, 0) * OFF, cubeletSign(k, 1) * OFF, cubeletSign(k, 2) * OFF];
		for (let v = 0; v < vertsPerBlock; v++) for (let a = 0; a < 3; a++) positions[v * 3 + a] -= centre[a];
		const colors = new Float32Array(vertsPerBlock * 3);
		for (let v = 0; v < vertsPerBlock; v++) {
			let sum = 0;
			for (let t = 0; t < 4; t++) sum += shell.tone[(v0 + v) * 4 + t];
			for (let t = 0; t < 4; t++) {
				const w = shell.tone[(v0 + v) * 4 + t] / Math.max(1, sum);
				for (let a = 0; a < 3; a++) colors[v * 3 + a] += tones[t][a] * w;
			}
		}
		const indices = new Uint32Array(indicesPerBlock);
		const i0 = k * indicesPerBlock;
		for (let i = 0; i < indicesPerBlock; i++) indices[i] = shell.index[i0 + i] - v0;
		out.push(
			geometry.fromArrays({
				positions,
				normals: { array: shell.normal.slice(v0 * 3, (v0 + vertsPerBlock) * 3), normalized: true },
				colors,
				indices,
			}),
		);
	}
	return out;
}
