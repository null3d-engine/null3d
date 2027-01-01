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
#import null3d::air::{WIND_FULL_HEIGHT, WIND_GROUND_HEIGHT, WindAir, wind_reading, wind_steady, wind_surge}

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

// <wind-sample>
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
