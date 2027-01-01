// The city under the lanes: the wet ground, the street lamps, the searchlights and the signs.
//
// The ground is one plane with one material. Its streets and markings come from the city plan in
// world units, and the weather add-on's water covers the road, so screen-space reflections smear
// the lamps and the lit windows down it where it is wet. The hero car has a reflection of its own,
// drawn by a camera under the road, which the wet road reads under the car, since screen-space
// reflections never see its underside. The lamps are a pool of point lights along the streets,
// drawn as glowing heads in one batch; the searchlights are spot lights that sweep the haze above
// the towers; and the signs are canvases drawn in code, refreshed through a scanline and a slow
// flicker.
import { math, type QualityPreset, quat, type SketchContext, type Texture } from '@null3d/engine';
import { EFFECT_LAYER } from '../../lib/layers';
import { HALF, PITCH, STREET, streetLine } from './layout';
import { type SkywayWet, WET_TARGETS } from './wet';

/** How much ground the plane covers, in meters: past the outer streets into the haze. */
const GROUND = 4200;
/** The share of the hero car's mirror image that the wet road shows, and the least of it that a
 * steep view keeps. */
const CAR_REFLECTION = { share: 0.7, steep: 0.35 };
/** The colours of the street lamps, as linear RGB. */
const LAMP_COLOURS = [
	[1.0, 0.5, 0.16],
	[0.24, 0.72, 1.0],
	[1.0, 0.28, 0.62],
	[0.55, 1.0, 0.7],
] as const;
/** How many lamps stand along each street of the plan, and how far apart, in meters. */
const LAMPS_PER_STREET = 9;
const LAMP_HEIGHT = 9;
/**
 * The lamps that cast soft shadows: three on each street of the camera's route. Each such lamp's
 * point light keeps this share of its light and a shadowed spot beside it takes the rest, with its
 * edge as wide as a lamp's glowing part, so the post's shadow softens toward the road under it.
 */
const LAMP_POINT_SHARE = 0.74;
const SOFT_LAMP_ANGLE = 0.08;
const SOFT_SPOT = { angle: 1.5, penumbra: 0.05 } as const;
const SOFT_LAMPS = new Set(['x:1', 'x:4', 'z:1', 'z:8']);
const SOFT_LAMP_INDICES = new Set([1, 4, 7]);
/** Texels on each side of the stain map, and of the steel mask page. */
const STAIN_TEXELS = 64;
const MASK_TEXELS = 32;
/** The steel's surface mask rules: moss, dirt, rust and wear. */
const STEEL_MASKS = { moss: 0.05, dirt: 0.45, rust: 0.55, wear: 0.3 } as const;
/** The mask amounts that turn every rule off while the occlusion mask still shades the steel. */
const ZERO_MASKS = { moss: 0, dirt: 0, rust: 0, wear: 0 } as const;
/**
 * A lamp post: how far from the street's centre line it stands, on the kerb, how far its arm
 * reaches over the road, and the thickness of its pole and its arm, in meters.
 */
const POST = { across: STREET / 2 + 0.8, reach: 3.6, pole: 0.26, arm: 0.16 };
/**
 * How far a lamp's light reaches at each preset, in meters. Each pixel of the city adds up the lamps
 * that reach it, so Low ends them past the pool of light under each one, where a lamp gives less than
 * a tenth of its brightest.
 */
const LAMP_RANGE: Record<QualityPreset, number> = { low: 32, medium: 64, high: 64, ultra: 64 };
/** The strength of one lamp's light, and of a searchlight, when the city's lights burn fully. */
const LAMP_INTENSITY = 2200;
const BEAM_INTENSITY = 90_000;

export const groundWgsl = /* wgsl */ `
#import null3d::noise::{fbm2, value2}
#import null3d::reflection::{rippled_reflection}

struct Uniforms {
    pitch: f32,
    street: f32,
    reflect: f32,
    steep: f32,
    wet0: vec4f,
    wet1: vec4f,
    wet2: vec4f,
}

var wetMirror: texture_2d<f32>;
var carMirror: texture_2d<f32>;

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
    var share = 0.0;
    if (wet1.y > 0.0) {
        // The asphalt's grain moves each pixel's sample across the mirror, so each reflected light
        // leaves a short broken streak on the wet road, while a puddle stays a clean mirror.
        let grain = vec2f(value2(p * wet2.z), value2(p * wet2.z + 29.0)) - 0.5;
        let smear = grain * vec2f(0.004, 0.3) * (1.0 - water);
        let rippled = normalize(vec3f(tilt.x, 1.0, tilt.y));
        let place = rippled_reflection(
            camera.viewProjection,
            input.relativePosition,
            rippled,
            vec3f(0.0, 1.0, 0.0),
            1.0,
        );
        mirrored = textureSampleLevel(
            wetMirror,
            wetMirrorSampler,
            place.xy + smear,
            0.0,
        ).rgb;
        share = clamp(wet1.y, 0.0, 1.0) * place.z;
    }

    // Water darkens the surface and smooths it, and the rings bend its normal. Light from the
    // mirror direction takes the place of the environment's reflection where the water shows.
    s.baseColor = s.baseColor * mix(1.0, wet1.x, water);
    s.roughness = mix(s.roughness, wet1.z, water);
    s.normal = normalize(mix(s.normal, vec3f(tilt.x, 1.0, tilt.y), water));
    s.reflection = vec4f(mirrored, share * (water + road));
    return s;
}
// </wet-surface>

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    // The distance to the nearest street's centre line, along each axis of the plan.
    let q = abs(fract(p / material.pitch) - vec2f(0.5)) * material.pitch;
    let across = select(q.y, q.x, q.x < q.y);
    let along = select(p.x, p.y, q.x < q.y);
    let halfStreet = material.street * 0.5;
    let pave = step(halfStreet, across);
    let kerb = step(halfStreet, across) * step(across, halfStreet + 3.0);

    // The asphalt's grain, the pavement beyond the kerb, and lane paint on the road. The water
    // darkens and smooths the road itself.
    let grain = 0.86 + 0.14 * fbm2(p * 1.7, 2u);
    var road = vec3f(0.019, 0.021, 0.026) * grain;
    var rough = 0.44;
    road = mix(road, vec3f(0.033, 0.034, 0.038), pave);
    rough = mix(rough, 0.62, pave);

    // Lane markings: edge lines and the dashes between the lanes, only on the road.
    let edge = step(abs(across - (halfStreet - 2.5)), 0.16);
    let divider = step(abs(across - (halfStreet - 8.5)), 0.13);
    let dash = step(fract(along / 11.0), 0.52);
    let paint = clamp((edge + divider * dash) * (1.0 - pave), 0.0, 1.0);
    road = mix(road, vec3f(0.36, 0.36, 0.34), paint);
    rough = mix(rough, 0.24, paint);

    s.baseColor = road;
    s.roughness = rough;
    s.metalness = 0.0;
    // The kerb catches a little of the city's light.
    s.emissive = kerb * vec3f(0.012, 0.013, 0.016);
    // Dry ground keeps its paint and grain, and reads no water, noise or car mirror.
    if (material.wet2.y <= 0.0) {
        return s;
    }
    // Water covers the road and leaves the pavement mostly dry.
    let depth = wet_noise_depth(p, 16.0) * (1.0 - pave);

    // The hero car's own reflection, which screen-space reflections cannot show, since its
    // underside never comes on screen. A camera under the road draws the car alone, mirrored, and
    // the wet road reads it by the pixel's place. That camera keeps the mirrored view's sides but
    // turns its up over, so the image stands upside down: the height turns about its middle. A road
    // shows what stands on it most at the angles a driver looks along it, and dry paving none of it.
    let wetEdge = 1.0 - material.wet0.x;
    let water = smoothstep(wetEdge, wetEdge + max(material.wet0.y, 1e-4), depth)
        * clamp(material.wet2.y, 0.0, 1.0);
    let carClip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let carUv = vec2f(0.5 + 0.5 * (carClip.x / carClip.w), 0.5 - 0.5 * (carClip.y / carClip.w));
    let car = textureSampleLevel(carMirror, carMirrorSampler, carUv, 0.0).rgb;
    let grazing = 1.0 - abs(dot(input.normal, input.viewDirection));
    s.emissive += car * water * material.reflect * mix(material.steep, 1.0, grazing);
    return wet_surface(s, input, depth, material.wet0, material.wet1, material.wet2);
}
`;

const signWgsl = /* wgsl */ `
var screen: texture_2d<f32>;

struct Uniforms { power: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let colour = textureSampleLevel(screen, screenSampler, input.uv, 0.0).rgb;
    // Below a texel to a pixel the scanline settles to even light, so a far sign never shimmers.
    let texels = fwidth(input.uv * vec2f(512.0, 256.0));
    let near = 1.0 - smoothstep(0.4, 1.2, max(texels.x, texels.y));
    let scan = 0.78 + 0.22 * sin(input.uv.y * 420.0 - frame.time * 9.0);
    let flicker = 0.92 + 0.08 * sin(frame.time * 11.0 + input.uv.x * 5.0);
    s.baseColor = vec3f(0.0);
    s.metalness = 0.0;
    s.roughness = 0.5;
    s.emissive = colour * mix(1.0, scan, near) * flicker * 1.7 * material.power;
    return s;
}
`;

/** The city around the lanes. */
export interface City {
	/**
	 * Draws the lights and signs of a preset. While `lowest` is true the city draws its driest,
	 * plainest form: no stains, no soft-shadowed lamp spots, no mask rules and no lamp-post shadows.
	 */
	fit(preset: QualityPreset, lowest?: boolean): void;
	/** Sets the share of the street lights and signs that burn, from 0 by day to 1 at night. */
	power(share: number): void;
	/** Sweeps the searchlights. Call once per frame with the sketch time. */
	update(t: number): void;
	/** Binds the texture that the wet road reads as the hero car's reflection. */
	setCarMirror(texture: Texture): void;
}

/** The colours and the words of the signs, in the order the signs take them. */
const SIGNS = [
	{ top: '#ff2d78', bottom: '#25063a', words: ['SKYWAY', 'TRANSIT'] },
	{ top: '#12e0ff', bottom: '#041a3a', words: ['NOODLE', 'BAR 24H'] },
	{ top: '#ffd23f', bottom: '#3a1a04', words: ['ZERO-G', 'COLA'] },
	{ top: '#8a5cff', bottom: '#0a0424', words: ['KAIJU', 'NIGHTS'] },
] as const;

/** Draws one sign on a canvas of its own: a wash, a band of light and two lines of text. */
function paintSign(
	index: number,
	width = 512,
	height = 256,
): { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D } {
	const sign = SIGNS[index % SIGNS.length] as (typeof SIGNS)[number];
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d');
	if (!context) throw new Error('the canvas has no 2D context');
	const wash = context.createLinearGradient(0, 0, width, height);
	wash.addColorStop(0, sign.top);
	wash.addColorStop(1, sign.bottom);
	context.fillStyle = wash;
	context.fillRect(0, 0, width, height);
	// A frame, a bright bar and the words, in a heavy sans face.
	context.strokeStyle = 'rgba(255,255,255,0.55)';
	context.lineWidth = 6;
	context.strokeRect(12, 12, width - 24, height - 24);
	context.fillStyle = 'rgba(255,255,255,0.22)';
	context.fillRect(30, 150, width - 60, 10);
	context.fillStyle = '#ffffff';
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	context.font = 'bold 76px sans-serif';
	context.fillText(sign.words[0], width / 2, 92);
	context.font = 'bold 40px sans-serif';
	context.fillText(sign.words[1], width / 2, 190);
	return { canvas, context };
}

/**
 * Builds the ground, the lamps, the searchlights, the signs and the stains. `carMirror` is the hero
 * car's reflection, which the wet road reads under the car, and `wet` the scene's rain wetness,
 * which the ground reads and the lamps' steel follows. `without` names the parts that a measurement
 * leaves out, so it can time one cost of the city on its own; a visitor's address names none.
 */
export function createCity(
	ctx: SketchContext,
	carMirror: Texture,
	without: ReadonlySet<string>,
	wet: SkywayWet,
	lowest = false,
): City {
	const { scene, geometry, materials, textures } = ctx;
	math.seed(5);
	/** True while the lowest quality tier draws the city's plain form. */
	let lowestNow = lowest;
	/** The city's own light share, kept so a tier change keeps the hour's light. */
	let powerShare = 1;

	// The ground: the city's plan and paint in the surface function, and the weather add-on's water
	// over them. The screen-space reflections draw the mirror here, so the block reads no planar
	// pass and takes the add-on's black stand-in.
	const surface = wet.surface;
	const groundMaterial = materials.shader({
		wgsl: groundWgsl,
		uniforms: {
			pitch: PITCH,
			street: STREET,
			reflect: CAR_REFLECTION.share,
			steep: CAR_REFLECTION.steep,
			...surface.uniforms,
		},
		textures: { wetMirror: surface.textures.wetMirror, carMirror },
		color: '#ffffff',
		roughness: 0.4,
	});
	if (!without.has('ground'))
		scene.createMesh({
			mesh: geometry.plane({ width: GROUND, height: GROUND }),
			material: groundMaterial,
			rotation: turnAbout('x', -Math.PI / 2),
			receiveShadows: !without.has('shadows'),
		});

	// Stains on the road: oil and rain water that sink into the ground and add their own sheen,
	// drawn as two instance batches of decal boxes that project down onto what lies inside them.
	const stains = roadStains(without);
	/** The stain rows and their batches, which the lowest tier leaves inactive. */
	const stainBatches: { batch: ReturnType<typeof scene.createInstances>; count: number }[] = [];
	/** True once the stain materials and batches are made. */
	let stainsMade = false;
	/** Makes the stain materials and their batches, once, on the first frame outside the tier. */
	const makeStains = (): void => {
		if (stainsMade) return;
		stainsMade = true;
		if (stains.length === 0) return;
		const map = textures.fromData({
			width: STAIN_TEXELS,
			height: STAIN_TEXELS,
			data: stainData(STAIN_TEXELS),
			colorSpace: 'srgb',
			mipmaps: true,
		});
		const box = geometry.box();
		for (const { colour, roughness, rows } of stains) {
			const material = materials.decal({
				mode: 'stain',
				map,
				color: colour,
				roughness,
				metalness: 0,
			});
			const batch = scene.createInstances(box, rows.length, { material, colors: true });
			rows.forEach(([x, z, width, depth], k) => {
				batch.positions.set([x, 0, z], k * 3);
				batch.rotations.set(DOWN, k * 4);
				batch.scales.set([width, depth, 0.6], k * 3);
			});
			batch.markDirty(0, rows.length);
			stainBatches.push({ batch, count: rows.length });
		}
	};
	if (!lowest) makeStains();

	// The lamps: posts on the kerbs, on either side of the street in turn, each with an arm that
	// reaches over the road. A point light sits at each head, and one batch each draws the poles,
	// the arms and the glowing heads. The lamps of the route's streets cast soft shadows too.
	const { heads, poles, arms } = planLamps(without);
	const streetLights: ReturnType<typeof scene.createPointLight>[] = [];
	const softShares: number[] = [];
	const softLights: ReturnType<typeof scene.createSpotLight>[] = [];
	for (const head of without.has('lamps') ? [] : heads) {
		const colour: [number, number, number] = [
			head.colour[0] as number,
			head.colour[1] as number,
			head.colour[2] as number,
		];
		const share = head.soft ? LAMP_POINT_SHARE : 1;
		// The lowest tier gives a soft lamp's whole light to its point light, with no shadowed spot.
		const point = lowest && head.soft ? 1 : share;
		streetLights.push(
			scene.createPointLight({
				position: [head.x, head.y, head.z],
				color: colour,
				intensity: LAMP_INTENSITY * point,
				range: LAMP_RANGE[ctx.quality.preset],
			}),
		);
		softShares.push(share);
		if (head.soft) {
			const spot = scene.createSpotLight({
				position: [head.x, head.y, head.z],
				direction: [0, -1, 0],
				color: colour,
				intensity: lowest ? 0 : LAMP_INTENSITY * (1 - LAMP_POINT_SHARE),
				range: LAMP_RANGE[ctx.quality.preset],
				...SOFT_SPOT,
				castShadows: !lowest,
				shadow: { angularSize: SOFT_LAMP_ANGLE },
			});
			if (lowest) spot.setVisible(false);
			softLights.push(spot);
		}
	}
	const headGlow = materials.shader({
		wgsl: /* wgsl */ `
struct Uniforms { power: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0);
    s.emissive = vec3f(1.0, 0.82, 0.55) * 6.0 * material.power;
    return s;
}`,
		uniforms: { power: 1 },
		contactShadows: false,
	});
	const glowBatch = scene.createInstances(geometry.box(), heads.length, {
		material: headGlow,
		layers: EFFECT_LAYER,
	});
	for (let k = 0; k < heads.length; k++) {
		const head = heads[k] as (typeof heads)[number];
		glowBatch.positions.set([head.x, head.y, head.z], k * 3);
		glowBatch.scales.set([0.9, 0.22, 0.9], k * 3);
	}
	glowBatch.markDirty(0, heads.length);
	const masks = steelMasked(without)
		? textures.fromData({
				width: MASK_TEXELS,
				height: MASK_TEXELS,
				data: steelMasks(MASK_TEXELS),
				colorSpace: 'linear',
			})
		: undefined;
	const steel = materials.standard({
		color: '#1c2026',
		roughness: 0.45,
		metalness: 0.8,
		// A tier start keeps the mask texture as occlusion and asks for no mask rule code.
		...(masks && { surfaceMasks: { texture: masks, ...(lowest ? ZERO_MASKS : STEEL_MASKS) } }),
	});
	wet.apply(steel, WET_TARGETS.lampSteel);
	const shadowCasters = !without.has('shadows');
	const poleBatch = scene.createInstances(geometry.box(), poles.length, {
		material: steel,
		castShadows: shadowCasters && !lowest,
	});
	for (let k = 0; k < poles.length; k++) {
		const pole = poles[k] as (typeof poles)[number];
		poleBatch.positions.set([pole.x, LAMP_HEIGHT / 2, pole.z], k * 3);
		poleBatch.scales.set([POST.pole, LAMP_HEIGHT + 0.2, POST.pole], k * 3);
	}
	poleBatch.markDirty(0, poles.length);
	const armBatch = scene.createInstances(geometry.box(), arms.length, {
		material: steel,
		castShadows: shadowCasters && !lowest,
	});
	for (let k = 0; k < arms.length; k++) {
		const arm = arms[k] as (typeof arms)[number];
		armBatch.positions.set([arm.x, LAMP_HEIGHT + 0.16, arm.z], k * 3);
		const long = POST.reach + POST.pole;
		armBatch.scales.set(
			arm.alongX ? [long, POST.arm, POST.arm] : [POST.arm, POST.arm, long],
			k * 3,
		);
	}
	armBatch.markDirty(0, arms.length);

	// Three searchlights over the city, sweeping the rain.
	const beams = [
		{ at: [-HALF * 0.5, 200, -HALF * 0.5], turn: 0.6, speed: 0.16 },
		{ at: [HALF * 0.6, 240, -HALF * 0.35], turn: 2.4, speed: 0.11 },
		{ at: [HALF * 0.1, 190, HALF * 0.6], turn: 4.2, speed: 0.14 },
	] as const;
	const spots = beams
		.filter(() => !without.has('beams'))
		.map((beam) =>
			scene.createSpotLight({
				position: [beam.at[0], beam.at[1], beam.at[2]],
				direction: [0, -1, 0],
				color: '#bcd6ff',
				intensity: BEAM_INTENSITY,
				range: 700,
				angle: 0.085,
				penumbra: 0.55,
			}),
		);

	// The signs, on the faces that look down the route's streets.
	const signs = [
		{ at: [-525, 33, 470], yaw: 0 },
		{ at: [-525, 40, 120], yaw: Math.PI },
		{ at: [-525, 30, -300], yaw: 0 },
		{ at: [525, 36, -260], yaw: Math.PI },
		{ at: [-262, 34, -75], yaw: Math.PI / 2 },
		{ at: [82, 42, -75], yaw: -Math.PI / 2 },
		{ at: [330, 30, 75], yaw: Math.PI / 2 },
		{ at: [-75, 38, 225], yaw: -Math.PI / 2 },
	] as const;
	const signMaterials: ReturnType<typeof materials.shader>[] = [];
	for (let k = 0; k < (without.has('signs') ? 0 : signs.length); k++) {
		const sign = signs[k] as (typeof signs)[number];
		const { canvas } = paintSign(k);
		const map = textures.fromCanvas(canvas);
		const material = materials.shader({
			wgsl: signWgsl,
			uniforms: { power: 1 },
			textures: { screen: map },
			alphaMode: 'opaque',
			fog: true,
		});
		signMaterials.push(material);
		scene.createMesh({
			mesh: geometry.plane({ width: 13, height: 6.5 }),
			material,
			position: [sign.at[0], sign.at[1], sign.at[2]],
			rotation: turnAbout('y', sign.yaw),
			layers: EFFECT_LAYER,
			castShadows: false,
		});
	}

	/** Writes the hour's light share into the lamps, signs and beams for the tier now. */
	const applyPower = (): void => {
		const share = powerShare;
		headGlow.setUniform('power', share);
		// A lit sign reads by day too, so it keeps nearly half its light while the city sleeps.
		for (const sign of signMaterials) sign.setUniform('power', 0.45 + 0.55 * share);
		for (let k = 0; k < streetLights.length; k++) {
			const soft = (softShares[k] as number) < 1;
			const point = lowestNow && soft ? 1 : (softShares[k] as number);
			(streetLights[k] as (typeof streetLights)[number]).setIntensity(
				LAMP_INTENSITY * point * share,
			);
		}
		for (const light of softLights)
			light.setIntensity(lowestNow ? 0 : LAMP_INTENSITY * (1 - LAMP_POINT_SHARE) * share);
		for (const spot of spots) spot.setIntensity(BEAM_INTENSITY * share);
	};

	return {
		fit(preset, lowest = false) {
			lowestNow = lowest;
			// On a live tier entry the ground's dry values must reach the core once: the wet surface's
			// uniform writes are skipped while the tier lasts, and the core would otherwise keep the
			// last rain and time and draw frozen rings over the stopped mirror.
			if (lowest) surface.update(groundMaterial, 0);
			// The tier draws no stains, casts no soft lamp shadows and lays no mask rules on the
			// steel, and its lamp posts cast no shadow. The stains are made on the first frame
			// outside the tier, so a tier start asks for no decal shaders.
			if (!lowest) makeStains();
			for (const { batch, count } of stainBatches) batch.setActiveCount(lowest ? 0 : count);
			for (const light of streetLights) light.setRange(LAMP_RANGE[preset]);
			for (const light of softLights) {
				light.setRange(LAMP_RANGE[preset]);
				light.setCastShadows(!lowest);
				light.setVisible(!lowest);
			}
			if (masks) steel.setSurfaceMasks(lowest ? false : STEEL_MASKS);
			const casts = shadowCasters && !lowest;
			poleBatch.setCastShadows(casts);
			armBatch.setCastShadows(casts);
			applyPower();
		},
		power(share) {
			powerShare = share;
			applyPower();
		},
		update(t) {
			// The water's rings move with the clock, and its values reach the ground's material. The dry
			// tier ground reads none of them, so its material takes no write.
			if (!lowestNow) surface.update(groundMaterial, t);
			for (let k = 0; k < spots.length; k++) {
				const beam = beams[k] as (typeof beams)[number];
				const turn = beam.turn + t * beam.speed;
				const tilt = 0.32 + 0.16 * Math.sin(t * 0.23 + k * 2.1);
				(spots[k] as (typeof spots)[number]).setDirection(
					Math.cos(turn) * tilt,
					1,
					Math.sin(turn) * tilt,
				);
			}
		},
		setCarMirror(texture) {
			groundMaterial.setMaps({ carMirror: texture });
		},
	};
}

/** A street lamp head: its place, its light's colour and whether it casts soft shadows. */
export interface LampHead {
	x: number;
	y: number;
	z: number;
	colour: readonly number[];
	soft: boolean;
}

/** The city's street lamps: their heads, their poles and the arms that reach over the road. */
export interface LampPlan {
	heads: LampHead[];
	poles: { x: number; z: number }[];
	arms: { x: number; z: number; alongX: boolean }[];
}

/**
 * Plans the street lamps without touching the scene. The lamps of the route's streets are the
 * soft lights unless the address leaves soft lamps or shadows out.
 */
export function planLamps(without: ReadonlySet<string>): LampPlan {
	const heads: LampHead[] = [];
	const poles: { x: number; z: number }[] = [];
	const arms: { x: number; z: number; alongX: boolean }[] = [];
	for (const axis of ['x', 'z'] as const) {
		for (let street = 1; street < 10; street++) {
			for (let lamp = 0; lamp < LAMPS_PER_STREET; lamp++) {
				const line = streetLine(street);
				const at = -HALF + ((lamp + 0.5) / LAMPS_PER_STREET) * HALF * 2;
				const colour = LAMP_COLOURS[(street + lamp) % LAMP_COLOURS.length] as readonly number[];
				const side = lamp % 2 === 0 ? 1 : -1;
				const post = line + side * POST.across;
				const head = line + side * (POST.across - POST.reach);
				const middle = line + side * (POST.across - POST.reach / 2);
				// A street along x runs its lamps along x, and stands them on its z side.
				const place = (across: number) =>
					axis === 'x' ? { x: at, z: across } : { x: across, z: at };
				const soft =
					!without.has('softlamps') &&
					!without.has('shadows') &&
					SOFT_LAMPS.has(`${axis}:${street}`) &&
					SOFT_LAMP_INDICES.has(lamp);
				heads.push({ ...place(head), y: LAMP_HEIGHT, colour, soft });
				poles.push(place(post));
				arms.push({ ...place(middle), alongX: axis !== 'x' });
			}
		}
	}
	return { heads, poles, arms };
}

/** The road's stains, or none when the address leaves them out. */
export function roadStains(
	without: ReadonlySet<string>,
): ReadonlyArray<(typeof ROAD_STAINS)[number]> {
	return without.has('stains') ? [] : ROAD_STAINS;
}

/** True when the lamp steel takes its surface mask, which the address may leave out. */
export function steelMasked(without: ReadonlySet<string>): boolean {
	return !without.has('masks');
}

/** A turn about one axis, as the quaternion that a mesh's rotation takes. */
function turnAbout(axis: 'x' | 'y', angle: number): [number, number, number, number] {
	const out = quat.create();
	quat.setAxisAngle(out, axis === 'x' ? [1, 0, 0] : [0, 1, 0], angle);
	return [out[0] as number, out[1] as number, out[2] as number, out[3] as number];
}

/** A turn that makes a box's +z axis up, so the box projects down onto the ground. */
const DOWN: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

/** The road's stains, by colour and roughness: each row is its place and its width and depth in meters. */
const ROAD_STAINS: readonly {
	colour: readonly [number, number, number];
	roughness: number;
	rows: readonly (readonly [number, number, number, number])[];
}[] = [
	{
		// Dark oil and grime, sunk into the ground with a sheen of its own.
		colour: [0.16, 0.13, 0.1],
		roughness: 0.12,
		rows: [
			[-525, 95, 14, 9],
			[-525, -35, 10, 16],
			[-380, -75, 18, 10],
			[-190, -75, 14, 8],
			[40, -75, 16, 11],
			[300, -75, 12, 14],
			[525, -170, 10, 18],
			[525, -360, 14, 12],
			[170, -525, 12, 16],
			[-525, 240, 12, 14],
		],
	},
	{
		// Rain water pooled where the road dips, bluer and smoother than the wet asphalt.
		colour: [0.3, 0.34, 0.4],
		roughness: 0.07,
		rows: [
			[-460, 260, 16, 12],
			[-525, 160, 12, 20],
			[-300, -75, 20, 9],
			[120, -75, 12, 16],
			[430, -75, 16, 12],
			[525, -250, 9, 20],
			[370, -525, 20, 10],
			[-60, -525, 14, 14],
			[-320, -525, 12, 18],
			[-525, -180, 10, 16],
			[-525, 400, 14, 18],
		],
	},
];

/** A number from 0 to 1 for a lattice point, from integer arithmetic alone. */
function lattice(x: number, y: number): number {
	let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Smooth value noise over the unit square, from the integer lattice, from 0 to 1. */
function smoothNoise(x: number, y: number): number {
	const [ix, iy] = [Math.floor(x), Math.floor(y)];
	const [fx, fy] = [x - ix, y - iy];
	const [sx, sy] = [fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)];
	const a = lattice(ix, iy) + (lattice(ix + 1, iy) - lattice(ix, iy)) * sx;
	const b = lattice(ix, iy + 1) + (lattice(ix + 1, iy + 1) - lattice(ix, iy + 1)) * sx;
	return a + (b - a) * sy;
}

/** The stain map: a soft, uneven blotch of white that fades to nothing at the box's edges. */
function stainData(size: number): Uint8Array {
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const u = (x + 0.5) / size;
			const v = (y + 0.5) / size;
			const r = Math.hypot((u - 0.5) * 2.1, (v - 0.5) * 1.9);
			const edge = r + (smoothNoise(u * 5 + 3, v * 5 + 7) - 0.5) * 0.42;
			const t = Math.min(1, Math.max(0, (1 - edge) / 0.45));
			const patch = 0.5 + 0.5 * smoothNoise(u * 8 + 13, v * 8 + 5);
			const at = (y * size + x) * 4;
			data.fill(255, at, at + 3);
			data[at + 3] = Math.round(255 * t * t * (3 - 2 * t) * patch);
		}
	}
	return data;
}

/**
 * The steel's surface mask: open faces, flat curvature, a patchy porosity that rust follows and
 * full lowness so dirt gathers over the posts and arms.
 */
function steelMasks(size: number): Uint8Array {
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const u = (x + 0.5) / size;
			const v = (y + 0.5) / size;
			const porous = 0.15 + 0.7 * smoothNoise(u * 5 + 2, v * 9 + 4);
			const at = (y * size + x) * 4;
			data[at] = Math.round(255 * (0.88 + 0.12 * smoothNoise(u * 4 + 9, v * 4 + 1)));
			data[at + 1] = 128;
			data[at + 2] = Math.round(255 * porous);
			data[at + 3] = 255;
		}
	}
	return data;
}
