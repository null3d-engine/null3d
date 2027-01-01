// Draws the plan of `skyline.ts`: the steel of the roofs, the neon, the blade signs and the bridges.
// Every kind is one batch of boxes, so the whole skyline's detail costs a few draws, and the engine
// skips the parts that the camera does not see.
import type { InstanceBatch, SketchContext, Texture } from '@null3d/engine';
import type { WetStandardOptions } from '../../addons/weather/index';
import { EFFECT_LAYER } from '../../lib/layers';
import {
	BLADE_WORDS,
	type Blade,
	type Box,
	BRIDGE,
	type Fittings,
	NEON_COLOURS,
	type Skyline,
} from './skyline';
import { WET_TARGETS, type WetApply } from './wet';

/** The skyline's detail. */
export interface Rooftops {
	/** Sets the share of the lights that burn, from 0 by day to 1 at night. */
	power(share: number): void;
	/** Draws the roofs' steel, or leaves it out in the lowest quality tier. */
	setLowest(lowest: boolean): void;
}

const steelWgsl = /* wgsl */ `
#import null3d::noise::{fbm2, random2}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // Rain has streaked the painted steel and rust has begun at its joints.
    let place = object.position.xz;
    let shade = random2(floor(place * 0.7));
    let streak = fbm2(vec2f((input.worldPosition.x + input.worldPosition.z) * 1.3, input.worldPosition.y * 0.22), 2u);
    s.baseColor = mix(vec3f(0.05, 0.055, 0.065), vec3f(0.13, 0.13, 0.135), shade) * (0.8 + 0.3 * streak);
    s.roughness = mix(0.45, 0.65, streak);
    s.metalness = 0.55;
    return s;
}
`;

const neonWgsl = /* wgsl */ `
#import null3d::noise::{random2}

struct Uniforms { power: f32 }

fn neon_colour(k: f32) -> vec3f {
    if (k < 0.5) { return vec3f(0.08, 0.72, 1.0); }
    if (k < 1.5) { return vec3f(1.0, 0.1, 0.42); }
    if (k < 2.5) { return vec3f(1.0, 0.5, 0.08); }
    if (k < 3.5) { return vec3f(0.42, 0.2, 1.0); }
    return vec3f(0.12, 1.0, 0.5);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.01);
    s.roughness = 0.3;
    // A few tubes buzz: they drop out for a moment now and then.
    let own = random2(object.position.xz * 0.37);
    let beat = random2(vec2f(floor(frame.time * 14.0), own * 91.0));
    let buzz = select(1.0, 0.25, own > 0.9 && beat > 0.72);
    s.emissive = neon_colour(object.values.x) * 3.2 * buzz * material.power;
    return s;
}
`;

const bladeWgsl = /* wgsl */ `
#import null3d::noise::{random2}

var words: texture_2d<f32>;

struct Uniforms { power: f32 }

fn blade_colour(k: f32) -> vec3f {
    if (k < 0.5) { return vec3f(0.08, 0.72, 1.0); }
    if (k < 1.5) { return vec3f(1.0, 0.1, 0.42); }
    if (k < 2.5) { return vec3f(1.0, 0.5, 0.08); }
    if (k < 3.5) { return vec3f(0.42, 0.2, 1.0); }
    return vec3f(0.12, 1.0, 0.5);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let tint = blade_colour(object.values.y);
    // The two broad faces carry the words. The narrow ones are the sign's steel edge.
    let broad = select(abs(input.normal.x), abs(input.normal.z), object.values.z > 0.5);
    let at = vec2f((object.values.x + clamp(input.uv.x, 0.02, 0.98)) / 8.0, input.uv.y);
    let ink = textureSample(words, wordsSampler, at);
    // The case round the letters glows with the sign's color, and a frame of tube runs round it.
    let edge = min(min(input.uv.x, 1.0 - input.uv.x) * 7.0, min(input.uv.y, 1.0 - input.uv.y) * 40.0);
    let tube = smoothstep(0.24, 0.34, edge) * (1.0 - smoothstep(0.5, 0.6, edge));
    let run = 0.72 + 0.28 * sin(input.uv.y * 26.0 - frame.time * 4.0 + object.values.w * 6.28);
    // The broken sign drops out again and again, and its lower half stays dark.
    let beat = random2(vec2f(floor(frame.time * 11.0), 7.0));
    let fails = mix(0.06, step(0.45, beat), step(0.42, input.uv.y));
    let works = select(1.0, fails, object.values.w > 1.5);
    let face = step(0.5, broad);
    s.baseColor = vec3f(0.012, 0.013, 0.016);
    s.roughness = 0.22;
    s.metalness = 0.3;
    s.emissive = face * works * material.power
        * (tint * (0.1 + 2.6 * tube * run) + mix(tint, vec3f(1.0), 0.65) * ink.r * 3.0);
    return s;
}
`;

const hallWgsl = /* wgsl */ `
#import null3d::noise::{random2}

struct Uniforms { power: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The way along the bridge and the height in its hall, in meters from its middle.
    let d = input.worldPosition - object.position;
    let along = select(d.z, d.x, object.values.x > 0.5);
    let side = step(abs(input.normal.y), 0.5);
    let bay = fract(along / 3.0);
    let rib = max(step(bay, 0.09), step(0.91, bay));
    let rail = max(step(d.y, -1.35), step(1.55, d.y));
    let glass = side * (1.0 - rib) * (1.0 - rail);
    // The hall behind the glass: a warm ceiling light that falls off to the floor, and people who
    // walk through it as soft dark shapes.
    let walk = along * 0.9 + frame.time * 0.8 * select(-1.0, 1.0, object.values.y > 0.5);
    let who = random2(vec2f(floor(walk), object.values.y * 37.0));
    let body = smoothstep(0.32, 0.18, abs(fract(walk) - 0.5)) * step(d.y, 0.45) * step(0.72, who);
    let hall = mix(vec3f(0.5, 0.36, 0.2), vec3f(1.0, 0.82, 0.58), smoothstep(-1.4, 1.6, d.y)) * (1.0 - 0.8 * body);
    // Under the floor, a line of light shows the bridge from the street.
    let across = select(d.x, d.z, object.values.x > 0.5);
    let under = step(input.normal.y, -0.5) * step(abs(abs(across) - 3.2), 0.16);
    s.baseColor = mix(vec3f(0.06, 0.065, 0.075), vec3f(0.01, 0.012, 0.016), glass);
    s.roughness = mix(0.45, 0.07, glass);
    s.metalness = mix(0.6, 0.1, glass);
    s.emissive = (hall * glass * 1.5 + vec3f(0.1, 0.7, 1.0) * under * 3.0) * material.power;
    return s;
}
`;

const liftWgsl = /* wgsl */ `
struct Uniforms { power: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let d = input.worldPosition - object.position;
    let side = step(abs(input.normal.y), 0.5);
    // A shaft of steel frames with a strip of glass up the middle of each face.
    let across = select(d.x, d.z, abs(input.normal.x) > 0.5);
    let floors = fract(input.worldPosition.y / 4.2);
    let pixel = fwidth(input.worldPosition.y / 4.2);
    let ring = mix(step(floors, 0.1), 0.1, smoothstep(0.3, 0.9, pixel));
    let glass = side * step(abs(across), 0.75) * (1.0 - ring);
    // The cabin rides up and down behind the glass, a bright box in a dim shaft.
    let top = 2.0 * object.position.y - 6.0;
    let ride = abs(fract(frame.time * 0.03 + object.values.x) * 2.0 - 1.0);
    let cabin = step(abs(input.worldPosition.y - 3.0 - ride * (top - 3.0)), 1.6);
    s.baseColor = mix(vec3f(0.06, 0.065, 0.075), vec3f(0.01, 0.012, 0.016), glass);
    s.roughness = mix(0.45, 0.08, glass);
    s.metalness = mix(0.6, 0.1, glass);
    s.emissive = vec3f(1.0, 0.8, 0.54) * glass * (0.22 + 2.4 * cabin) * material.power;
    return s;
}
`;

/** Draws the words of the blade signs, a column for each, their letters one under another. */
function paintWords(ctx: SketchContext): Texture {
	const [column, height] = [128, 1024];
	const canvas = new OffscreenCanvas(column * BLADE_WORDS.length, height);
	const context = canvas.getContext('2d');
	if (!context) throw new Error('the canvas has no 2D context');
	context.fillStyle = '#000000';
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.fillStyle = '#ffffff';
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	BLADE_WORDS.forEach((word, k) => {
		const step = (height - 90) / word.length;
		context.font = `bold ${Math.min(92, step * 0.86)}px sans-serif`;
		for (let c = 0; c < word.length; c++)
			context.fillText(word[c] as string, (k + 0.5) * column, 45 + (c + 0.5) * step);
	});
	return ctx.textures.fromCanvas(canvas);
}

/**
 * Builds the roofs, the lights and the bridges of the towers. `without` names the parts that a
 * measurement leaves out; a visitor's address names none. While `lowestStart` is true the detail
 * stays unmade until the tier leaves, so a tier start spends nothing on it.
 */
export function createRooftops(
	ctx: SketchContext,
	{ bridges, signs, sparking }: Skyline,
	{ steel, neon }: Fittings,
	without: ReadonlySet<string>,
	wet?: WetApply,
	lowestStart = false,
): Rooftops {
	const { scene, geometry, materials } = ctx;
	const box = geometry.box();
	const shades = !without.has('shadows');
	/** Every batch of detail, which the lowest tier leaves out. */
	const detailBatches: { batch: InstanceBatch; count: number }[] = [];
	const lights: ReturnType<typeof materials.shader>[] = [];
	/** The share of the lights that burns, which the detail materials take when made. */
	let shareNow = 1;
	/** True once the detail materials, the signs' words and the batches are made. */
	let built = false;
	/** Makes the roofs, the lights and the bridges, once. A tier start leaves them unmade. */
	const build = (): void => {
		if (built) return;
		built = true;
		/** Draws `boxes` as one batch, with the four values that `values` gives each of them. */
		const draw = (
			boxes: readonly Box[],
			material: ReturnType<typeof materials.shader>,
			values?: (index: number) => readonly number[],
			layers?: number,
		): InstanceBatch | undefined => {
			if (boxes.length === 0) return undefined;
			const batch = scene.createInstances(box, boxes.length, {
				material,
				castShadows: shades && layers === undefined,
				receiveShadows: shades && layers === undefined,
				...(values && { values: true }),
				...(layers !== undefined && { layers }),
			});
			boxes.forEach((part, k) => {
				batch.positions.set([part.x, part.y, part.z], k * 3);
				batch.scales.set([part.width, part.height, part.depth], k * 3);
				if (values) (batch.values as Float32Array).set(values(k), k * 4);
			});
			batch.markDirty(0, boxes.length);
			detailBatches.push({ batch, count: boxes.length });
			return batch;
		};
		const metal = materials.shader({ wgsl: steelWgsl, contactShadows: false });
		// The roofs' steel and the bridges' casings stand in the rain, so water darkens them and gives
		// their faces a gloss. The neon tubes and the blade signs are light sources and stay dry.
		wet?.(metal, WET_TARGETS.roofSteel);
		const light = (
			wgsl: string,
			textures?: Record<string, Texture>,
			wetOptions?: WetStandardOptions,
		) => {
			const material = materials.shader({
				wgsl,
				uniforms: { power: 1 },
				...(textures && { textures }),
				contactShadows: false,
			});
			if (wetOptions) wet?.(material, wetOptions);
			lights.push(material);
			return material;
		};
		if (!without.has('roofs')) draw(steel, metal);
		if (!without.has('neon')) {
			const tubes = light(neonWgsl);
			draw(neon, tubes, (k) => [(neon[k]?.color ?? 0) % NEON_COLOURS, 0, 0, 0], EFFECT_LAYER);
			draw(signs, light(bladeWgsl, { words: paintWords(ctx) }), (k) => {
				const blade = signs[k] as Blade;
				return [
					blade.word,
					blade.color,
					blade.alongZ ? 1 : 0,
					blade === sparking ? 2 : (k * 0.37) % 1,
				];
			});
		}
		if (!without.has('bridges')) {
			// Two lift towers carry each hall and reach over it, and glow like it behind their glass.
			const lifts: Box[] = [];
			const plates: Box[] = [];
			const halls = bridges.map(({ x, y, z, alongX }): Box => {
				const { length, width, height, tower, rise } = BRIDGE;
				const tall = y + height / 2 + rise;
				for (const side of [-1, 1]) {
					const out = side * (length / 2 - tower / 2);
					lifts.push({
						x: alongX ? x + out : x,
						y: tall / 2,
						z: alongX ? z : z + out,
						width: alongX ? tower : width * 0.62,
						height: tall,
						depth: alongX ? width * 0.62 : tower,
					});
				}
				// The roof's plate hangs over the glass on both sides.
				plates.push({
					x,
					y: y + height / 2,
					z,
					width: alongX ? length + 1 : width + 1.2,
					height: 0.5,
					depth: alongX ? width + 1.2 : length + 1,
				});
				return {
					x,
					y,
					z,
					// The hall ends inside the lift towers, so no two faces share a plane.
					width: alongX ? length - 1 : width,
					height,
					depth: alongX ? width : length - 1,
				};
			});
			draw(plates, metal);
			draw(lifts, light(liftWgsl, undefined, WET_TARGETS.bridgeCasings), (k) => [
				(k * 0.618) % 1,
				0,
				0,
				0,
			]);
			draw(halls, light(hallWgsl, undefined, WET_TARGETS.bridgeCasings), (k) => [
				bridges[k]?.alongX ? 1 : 0,
				(k * 0.618) % 1,
				0,
				0,
			]);
		}
		// The signs keep some of their light by day, as the shop signs do.
		for (const material of lights) material.setUniform('power', 0.3 + 0.7 * shareNow);
	};
	if (!lowestStart) build();
	return {
		power(share) {
			shareNow = share;
			for (const material of lights) material.setUniform('power', 0.3 + 0.7 * share);
		},
		setLowest(lowest) {
			if (!lowest) build();
			for (const { batch, count } of detailBatches) batch.setActiveCount(lowest ? 0 : count);
		},
	};
}
