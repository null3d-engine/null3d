// The wind add-on's own page, which the listing check opens and the image tests draw. A field of
// cards stands in for plants: each card reads the air at its own place in every vertex, so a gust
// that crosses the field makes the cards lean and a body that moves through them leaves a wake.
//
// Switches: `?frozen=1` takes the gust and the swirl out, so the air is a steady wind and nothing
// moves between two times. `?still=1` stops the body after a second, so its wake stays where it
// made it. `?camera=still` holds the camera, so the air alone moves the picture. `?box=0` gives the
// reader no grid, which is what a device without float targets gets, so every card works its air
// out from the steady field. `?push=0` stops the body from shoving the air, which gives a picture
// its control. `?surge=<strength>` turns on long gusts of that strength, the first of which starts
// as the sketch does and holds past its fifth second. `?capture=<seconds>` makes the sketch ask the
// page for the frame once it reaches that time.
import { defineSketch, type SketchContext } from '@null3d/engine';
import { createWind } from '../src/index.ts';

const params = new URL(import.meta.url).searchParams;
const FROZEN = params.get('frozen') === '1';
const STILL = params.get('still') === '1';
/** The long gusts' strength, which zero turns off. */
const SURGE = Number(params.get('surge')) || 0;
/** A still camera leaves the field as the only thing that can move the picture. */
const STILL_CAMERA = params.get('camera') === 'still';
/** The box's width across the ground, which zero turns off so that the reader works out the air. */
const BOX = Number(params.get('box') ?? 96);
/** True while the body shoves the air, which a control's page turns off. */
const PUSHES = params.get('push') !== '0';
/** The time at which the page captures its frame, or none. */
const CAPTURE = params.get('capture');

/** The cards: how many, and how far they stand from the middle. */
const CARDS = 3_000;
const GROUND = 36;
/** The body that moves through the air, and how often it shoves it. */
const BODY_SPEED = 0.9;
const BODY_PUSH_MS = 250;
/**
 * Where the camera starts: across the wind, so a card's lean shows on screen instead of pointing at
 * the eye.
 */
const START = Math.PI / 2;
/** The place of the one gust, and the place each push is made at, kept so no frame allocates one. */
const GUST_AT: [number, number] = [-20, -14];
const PUSH_AT: [number, number] = [0, 0];

/** The card's material: a plane whose top leans with the air at its foot. */
const card = /* wgsl */ `
#import null3d::noise::{lattice, to_unit, value3}

var wind: texture_2d_array<f32>;

struct Uniforms {
    // The field's box: its near corner across the ground, its width, and how much the cards lean.
    origin: vec2f,
    size: f32,
    sway: f32,
    // How much slower the air is at the ground.
    ground: f32,
    // The steady settings that the sampling function works the air out from beyond the box.
    base: vec4f,
    gust: vec4f,
    swirl: vec4f,
    // The gust that a page sent: its place in x and z, its strength, and when it was sent.
    sent: vec4f,
    // The long gusts: their strength, the time from one to the next, their hold and their turn.
    surge: vec4f,
    // The first layer of the state that the grid's last run wrote.
    layer: i32,
}

// <wind-steady>
/// The height over which the air slows to the ground, in meters.
const WIND_GROUND_HEIGHT: f32 = 2.0;
/// The distance over which the noise's curl is measured, in noise cells.
const WIND_CURL_STEP: f32 = 0.02;
/// How long a gust that a page sends keeps its strength, in seconds, before the air is steady again.
const WIND_SENT_LIFE: f32 = 8.0;
/// The height that the grid samples at, where the air moves at its full speed. The grid stores the
/// air at this height, and a reader outside the grid's box works it out at the same height, so the
/// two meet at the box's edge.
const WIND_FULL_HEIGHT: f32 = 100.0;
/// How long a long gust takes to rise to its strength, in seconds.
const WIND_SURGE_RISE: f32 = 1.2;
/// How long a long gust takes to fall back to the steady wind, in seconds.
const WIND_SURGE_FALL: f32 = 1.2;
/// The least calm between two long gusts, in seconds.
const WIND_SURGE_REST: f32 = 2.0;
/// The share of the set hold by which one long gust's hold may differ, either way.
const WIND_SURGE_SPREAD: f32 = 0.3;
/// The least share of the turn by which a long gust's heading leaves the wind's.
const WIND_SURGE_LEAST_TURN: f32 = 0.35;

/// The air's settings: its rule of place and time, the preset's gust and the swirl, and the gust
/// that a page sends. The grid's pass takes the first three vectors from its values and solves a
/// sent gust itself; a reader takes all four from its own settings.
struct WindAir {
    /// The time in seconds, the wind's speed and its heading in radians, and how much slower the
    /// air is at the ground.
    time: f32,
    speed: f32,
    heading: f32,
    ground: f32,
    /// The gust's strength, its radius in meters, its wave number and how fast it travels.
    gustStrength: f32,
    gustRadius: f32,
    gustWave: f32,
    gustSpeed: f32,
    /// The swirl's strength, its size, how fast its pattern drifts and its seed.
    swirl: f32,
    swirlScale: f32,
    swirlDrift: f32,
    seed: f32,
    /// The gust a page sent: its ground place in x and z, its strength in meters a second, and the
    /// time it was sent. Its strength is zero until a page sends one, and after it fades.
    sentX: f32,
    sentZ: f32,
    sentStrength: f32,
    sentBorn: f32,
    /// The long gusts: their strength in meters a second, the time from one to the next in
    /// seconds, how long each holds in seconds, and how far each one's heading may turn from the
    /// wind's, in radians. A strength of zero sends none.
    surgeStrength: f32,
    surgeEvery: f32,
    surgeHold: f32,
    surgeTurn: f32,
}

/// One long gust of the schedule: the time it starts, how long it holds, and its heading.
struct WindSurge {
    start: f32,
    hold: f32,
    heading: f32,
}

/// The field's settings read from three value vectors: the air, the gust and the swirl.
fn wind_air(v0: vec4f, v1: vec4f, v2: vec4f) -> WindAir {
    var air: WindAir;
    air.time = v0.x;
    air.speed = v0.y;
    air.heading = v0.z;
    air.ground = v0.w;
    air.gustStrength = v1.x;
    air.gustRadius = v1.y;
    air.gustWave = v1.z;
    air.gustSpeed = v1.w;
    air.swirl = v2.x;
    air.swirlScale = v2.y;
    air.swirlDrift = v2.z;
    air.seed = v2.w;
    // The grid solves a gust that a page sends itself, from the ring of pushes and gusts, so its
    // readers hold no sent gust here.
    air.sentX = 0.0;
    air.sentZ = 0.0;
    air.sentStrength = 0.0;
    air.sentBorn = 0.0;
    // The long gusts blow the same at every place, so the grid holds none: a reader adds them over
    // the grid's air.
    air.surgeStrength = 0.0;
    air.surgeEvery = 0.0;
    air.surgeHold = 0.0;
    air.surgeTurn = 0.0;
    return air;
}

/// The height's factor of the wind: one at the top, and one less the ground's share at the ground.
fn wind_profile(air: WindAir, y: f32) -> f32 {
    return 1.0 - air.ground * exp(-max(y, 0.0) / WIND_GROUND_HEIGHT);
}

/// The stream function of the swirl, in noise cells, at a place and a time.
fn wind_stream(air: WindAir, p: vec3f) -> f32 {
    let drift = air.swirlDrift * air.time;
    let q = vec3f(
        p.x * air.swirlScale + drift + air.seed,
        p.y * air.swirlScale,
        p.z * air.swirlScale + drift * 0.5,
    );
    return value3(q);
}

/// The turn that one gust gives the air at a place, in meters a second: a wave of turns that travels
/// along the heading. The turns are rings about the gust's center and depend only on the distance to
/// it, so a ring of air turns without piling up.
fn wind_gust_wave(air: WindAir, center: vec2f, strength: f32, p: vec3f, height: f32) -> vec3f {
    let g = vec2f(p.x - center.x, p.z - center.y);
    let distance = length(g) / air.gustRadius;
    let reach = distance * distance;
    if (reach >= 9.0) {
        return vec3f(0.0);
    }
    let envelope = exp(-reach) * cos(distance * air.gustWave) * strength * height;
    return vec3f((g.y / air.gustRadius) * envelope, 0.0, -(g.x / air.gustRadius) * envelope);
}

/// The longest that one long gust and the calm after it last, in seconds.
fn wind_surge_longest(air: WindAir) -> f32 {
    return WIND_SURGE_RISE + air.surgeHold * (1.0 + WIND_SURGE_SPREAD) + WIND_SURGE_FALL
        + WIND_SURGE_REST;
}

/// The time from one long gust's slot to the next, in seconds: the set time, or the longest gust
/// and its calm when the set time is shorter. Each slot holds one gust.
fn wind_surge_cycle(air: WindAir) -> f32 {
    return max(air.surgeEvery, wind_surge_longest(air));
}

/// The long gust of slot k. Its start within the slot, its hold and its heading come from
/// integer hashes of the slot and the seed, so every reader works out the same gust. The gusts
/// blow from the two sides of the wind in turn, each at least about a third of the turn from it,
/// so each gust comes from a new direction.
fn wind_surge_of(air: WindAir, cycle: f32, k: i32) -> WindSurge {
    let seed = i32(floor(air.seed));
    let offset = to_unit(lattice(vec3i(k, 1, seed)).x);
    let stretch = to_unit(lattice(vec3i(k, 2, seed)).x);
    let veer = to_unit(lattice(vec3i(k, 3, seed)).x);
    var surge: WindSurge;
    surge.start = f32(k) * cycle + offset * (cycle - wind_surge_longest(air));
    surge.hold = air.surgeHold * (1.0 + WIND_SURGE_SPREAD * (2.0 * stretch - 1.0));
    let side = select(-1.0, 1.0, (k & 1) == 0);
    surge.heading = air.heading + air.surgeTurn * side * (WIND_SURGE_LEAST_TURN + (1.0 - WIND_SURGE_LEAST_TURN) * veer);
    return surge;
}

/// How far a long gust has risen, from 0 to 1, an age in seconds after it starts: a straight rise,
/// the hold and a straight fall.
fn wind_surge_level(age: f32, hold: f32) -> f32 {
    let rise = clamp(age / WIND_SURGE_RISE, 0.0, 1.0);
    let fall = clamp((WIND_SURGE_RISE + hold + WIND_SURGE_FALL - age) / WIND_SURGE_FALL, 0.0, 1.0);
    return min(rise, fall);
}

/// The long gust's pulse: a slow noise in time from 0.8 to 1.2, so a gust swells and eases while it
/// holds.
fn wind_surge_flicker(air: WindAir) -> f32 {
    let at = air.time * 1.3;
    let whole = floor(at);
    let f = at - whole;
    let seed = i32(floor(air.seed));
    let a = to_unit(lattice(vec3i(i32(whole), 4, seed)).x);
    let b = to_unit(lattice(vec3i(i32(whole) + 1, 4, seed)).x);
    return 0.8 + 0.4 * mix(a, b, f * f * (3.0 - 2.0 * f));
}

/// The long gusts' air across the ground, in meters a second. A gust blows the same at every
/// place, so it adds no pile-up to the air. A slot's gust ends before the next slot starts, so only
/// the gust of the time's own slot blows.
fn wind_surge(air: WindAir) -> vec2f {
    if (air.surgeStrength <= 0.0) {
        return vec2f(0.0);
    }
    let cycle = wind_surge_cycle(air);
    let surge = wind_surge_of(air, cycle, i32(floor(air.time / cycle)));
    let level = wind_surge_level(air.time - surge.start, surge.hold);
    if (level <= 0.0) {
        return vec2f(0.0);
    }
    let strength = level * air.surgeStrength * wind_surge_flicker(air);
    return vec2f(cos(surge.heading), sin(surge.heading)) * strength;
}

/// A damped spring's answer, an age in seconds after the air's slope changes by one: zero before
/// the change, then a swing that dies away.
fn wind_spring_kick(age: f32, decay: f32, swing: f32) -> f32 {
    if (age <= 0.0) {
        return 0.0;
    }
    return exp(-decay * age) * sin(swing * age) / swing;
}

/// How far a springy plant leads or trails the long gusts, as air across the ground in meters a
/// second. A plant adds it to the air before it bends, so it overshoots as a gust arrives and
/// swings back past rest as the gust dies. The frequency is the plant's own swing in hertz, and the
/// damping its share of the damping that stops a swing at once. The gust rises and falls in
/// straight lines, and a spring answers each bend of such a line with a swing of its own, so the
/// swing comes from the gusts' times alone and needs no state. The swings of this slot's gust and
/// the one before it may both still move.
fn wind_surge_spring(air: WindAir, frequency: f32, damping: f32) -> vec2f {
    if (air.surgeStrength <= 0.0 || frequency <= 0.0) {
        return vec2f(0.0);
    }
    let omega = 6.2831853 * frequency;
    let decay = damping * omega;
    let swing = omega * sqrt(max(1.0 - damping * damping, 0.01));
    let cycle = wind_surge_cycle(air);
    let now = i32(floor(air.time / cycle));
    let rise = 1.0 / WIND_SURGE_RISE;
    let fall = 1.0 / WIND_SURGE_FALL;
    var v = vec2f(0.0);
    for (var back = 0; back < 2; back = back + 1) {
        let surge = wind_surge_of(air, cycle, now - back);
        let age = air.time - surge.start;
        let top = WIND_SURGE_RISE + surge.hold;
        let lead = rise * (wind_spring_kick(age - WIND_SURGE_RISE, decay, swing)
            - wind_spring_kick(age, decay, swing))
            + fall * (wind_spring_kick(age - top, decay, swing)
            - wind_spring_kick(age - top - WIND_SURGE_FALL, decay, swing));
        v += vec2f(cos(surge.heading), sin(surge.heading)) * lead;
    }
    return v * air.surgeStrength;
}

/// The wind's steady velocity at a world place, in meters a second: the base wind, the gust that
/// travels through it, the long gusts, the swirl, and the gust that a page sent, which travels from
/// its own place. A page's pushes reach readers only through the grid.
fn wind_steady(air: WindAir, p: vec3f) -> vec3f {
    let height = wind_profile(air, p.y);
    let cosHeading = cos(air.heading);
    let sinHeading = sin(air.heading);
    var v = vec3f(cosHeading * air.speed * height, 0.0, sinHeading * air.speed * height);
    let surge = wind_surge(air) * height;
    v.x += surge.x;
    v.z += surge.y;

    let travel = air.gustSpeed * air.time;
    v += wind_gust_wave(air, vec2f(cosHeading * travel, sinHeading * travel), air.gustStrength, p, height);

    // The gust that a page sent: the same wave, from the place it was sent, carried along the
    // heading and fading over its life so the air comes back to its steady state.
    if (air.sentStrength != 0.0) {
        let age = air.time - air.sentBorn;
        if (age >= 0.0 && age < WIND_SENT_LIFE) {
            let sentTravel = air.gustSpeed * age;
            let wane = 1.0 - age / WIND_SENT_LIFE;
            v += wind_gust_wave(
                air,
                vec2f(air.sentX + cosHeading * sentTravel, air.sentZ + sinHeading * sentTravel),
                air.sentStrength * wane,
                p,
                height,
            );
        }
    }

    // The swirl: the curl of one stream function in the ground plane. The function varies slowly,
    // so a short step measures the slope.
    let step = WIND_CURL_STEP / air.swirlScale;
    let front = wind_stream(air, p + vec3f(0.0, 0.0, step));
    let back = wind_stream(air, p - vec3f(0.0, 0.0, step));
    let right = wind_stream(air, p + vec3f(step, 0.0, 0.0));
    let left = wind_stream(air, p - vec3f(step, 0.0, 0.0));
    let scale = air.swirl * height / (2.0 * step);
    v.x += (front - back) * scale;
    v.z -= (right - left) * scale;
    return v;
}
// </wind-steady>

// <wind-sample>
/// The air's steady settings as a reader holds them: the base wind in the first vector, the gust in
/// the second, the swirl in the third, the gust that a page sent in the fourth and the long gusts
/// in the fifth, with the time that the reader's own frame gives.
fn wind_reading(
    base: vec4f, gust: vec4f, swirl: vec4f, sent: vec4f, surge: vec4f, time: f32,
) -> WindAir {
    var air: WindAir;
    air.time = time;
    air.speed = base.x;
    air.heading = base.y;
    air.ground = base.z;
    air.seed = base.w;
    air.gustStrength = gust.x;
    air.gustRadius = gust.y;
    air.gustWave = gust.z;
    air.gustSpeed = gust.w;
    air.swirl = swirl.x;
    air.swirlScale = swirl.y;
    air.swirlDrift = swirl.z;
    air.sentX = sent.x;
    air.sentZ = sent.y;
    air.sentStrength = sent.z;
    air.sentBorn = sent.w;
    air.surgeStrength = surge.x;
    air.surgeEvery = surge.y;
    air.surgeHold = surge.z;
    air.surgeTurn = surge.w;
    return air;
}

/// The air at a world place: the wind across the ground in red and blue, the wind's rise in green,
/// and its speed in alpha, at the height the field's texture holds it. Inside the box the grid's
/// state gives it, with one read, and the long gusts, which the grid does not hold, add to it.
/// Outside the box, and on a device that keeps no grid, the steady field gives it, so the air
/// carries on past the box instead of holding the box's edge.
fn wind_sample(world: vec3f, origin: vec2f, size: f32, layer: i32, air: WindAir) -> vec4f {
    if (size > 0.0) {
        let uv = (vec2f(world.x, world.z) - origin) / size;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            // The grid keeps the air across the ground in red and green, the pressure in blue and
            // the step of its cycle in alpha.
            let state = textureSampleLevel(wind, windSampler, uv, layer, 0.0);
            let across = state.rg + wind_surge(air);
            return vec4f(across.x, 0.0, across.y, length(across));
        }
    }
    let v = wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z));
    return vec4f(v, length(v));
}
// </wind-sample>

fn vertexOffset(input: VertexInput) -> vec3f {
    let place = object.position + input.position;
    let air = wind_reading(
        material.base, material.gust, material.swirl, material.sent, material.surge, frame.time,
    );
    let air_at_place = wind_sample(place, material.origin, material.size, material.layer, air);
    // The air slows near the ground, and a card's top leans more than its foot.
    let height = 1.0 - material.ground * exp(-max(place.y, 0.0) / WIND_GROUND_HEIGHT);
    return vec3f(air_at_place.r, 0.0, air_at_place.b) * (material.sway * height * input.uv.y);
}
`;

export default defineSketch((ctx: SketchContext) => {
	const { scene, geometry, time } = ctx;
	scene.setBackground({ sky: { sunPosition: [0.4, 0.5, -0.6], cloudCoverage: 0.2 } });
	const camera = scene.createPerspectiveCamera({
		fov: 42,
		near: 0.5,
		far: 400,
		position: [0, 6.5, 22],
		target: [0, 1.2, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.5, -1, -0.3], intensity: 3, castShadows: true });
	scene.createAmbientLight({ intensity: 0.45 });

	const wind = createWind(ctx, {
		camera,
		box: BOX,
		grid: 64,
		air: FROZEN ? { gustStrength: 0, swirl: 0 } : { gustSpeed: 16 },
	});
	// A slot no longer than the longest gust leaves no room before the gust, so the first one starts
	// at the sketch's start: it is fully up from 1.2 seconds and holds past the fifth.
	if (SURGE > 0) wind.setSurges({ strength: SURGE, every: 0 });

	scene.createMesh({
		mesh: geometry.plane({ width: GROUND * 2, height: GROUND * 2 }),
		material: ctx.materials.standard({ color: '#5f6b4a', roughness: 1 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});

	// The box follows the camera, so the cards' uniforms follow the box. One object and one pair
	// of numbers hold them, and the material copies what `set` gives it. The steady settings do not
	// change in this page, so the material takes them once.
	const cardValues = { origin: [wind.field.origin[0], wind.field.origin[1]] as [number, number] };
	const cardMaterial = ctx.materials.shader({
		wgsl: card,
		color: '#cfd6a8',
		roughness: 0.85,
		textures: { wind: wind.field.texture },
		uniforms: {
			origin: cardValues.origin,
			size: wind.field.size,
			sway: 0.12,
			ground: FROZEN ? 0 : 0.5,
			base: wind.field.air.base,
			gust: wind.field.air.gust,
			swirl: wind.field.air.swirl,
			sent: wind.field.air.sent,
			surge: wind.field.air.surge,
			layer: wind.field.texture.layer,
		},
	});
	/** The field's texture that the cards read. */
	let cardTexture = wind.field.texture;
	const cards = scene.createInstances(
		geometry.plane({ width: 0.3, height: 1.1, heightSegments: 4 }),
		CARDS,
		{
			material: cardMaterial,
			castShadows: true,
		},
	);
	const positions = cards.positions as Float32Array;
	for (let i = 0; i < CARDS; i++) {
		// A ring of cards with a hole in the middle, so the body has room to pass through.
		const angle = i * 2.399_963_2;
		const radius = 3 + Math.sqrt(i / CARDS) * GROUND;
		positions[i * 3] = Math.cos(angle) * radius;
		positions[i * 3 + 1] = 0;
		positions[i * 3 + 2] = Math.sin(angle) * radius;
	}
	cards.markDirty();

	const material = ctx.materials.standard({ color: '#c4562f', roughness: 0.5, metalness: 0.2 });
	const body = scene.createMesh({
		mesh: geometry.sphere({ radius: 0.9 }),
		material,
		dynamic: true,
		castShadows: true,
	});
	let pushed = 0;
	let sent = false;
	let captured = false;
	let elapsed = 0;

	return {
		onUpdate(dt: number) {
			elapsed += dt;
			// The frozen page holds the body and the camera still, so the only thing that could
			// move the cards is the air. The still page lets the body go until a second in, so its
			// wake stays behind it.
			const moving = !FROZEN && (!STILL || elapsed < 1);
			const turn = (FROZEN || STILL ? Math.min(elapsed, 1) : elapsed) * BODY_SPEED;
			const x = Math.cos(turn) * 9;
			const z = Math.sin(turn) * 9;
			body.setPosition(x, 1.4, z);
			// The body shoves the air as it goes, so the wake trails behind it.
			if (PUSHES && moving && time.now - pushed > BODY_PUSH_MS / 1000) {
				PUSH_AT[0] = x;
				PUSH_AT[1] = z;
				wind.push(PUSH_AT, 4);
				pushed = time.now;
			}
			// One gust arrives from upwind, so the cards change as it passes over them.
			if (!FROZEN && !sent && time.now > 0) {
				wind.gust(GUST_AT);
				sent = true;
			}
			wind.update();
			cardValues.origin[0] = wind.field.origin[0];
			cardValues.origin[1] = wind.field.origin[1];
			cardMaterial.set(cardValues);
			// A preset change may make the field's grid again, with a new texture, or keep no grid.
			if (wind.field.texture !== cardTexture) {
				cardTexture = wind.field.texture;
				cardMaterial.setMaps({ wind: cardTexture });
				cardMaterial.setUniform('size', wind.field.size);
			}
			// The pass keeps two states, and the newest one moves between them as the cycles run.
			cardMaterial.setUniform('layer', wind.field.texture.layer);
			// The camera circles slowly, so the cost gate measures frames that change.
			const view = START + (FROZEN || STILL_CAMERA ? 0 : 0.12 * elapsed);
			camera.setPosition(Math.cos(view) * 22, 6.5, Math.sin(view) * 22);
			camera.lookAt(0, 1.2, 0);
			if (CAPTURE !== null && !captured && time.now >= Number(CAPTURE)) {
				captured = true;
				// A device that keeps no grid turns the air out from the steady field, which has no
				// pushes, so the page says which of the two pictures it drew.
				ctx.page.post('capture', { grid: wind.field.size });
			}
		},
	};
});
