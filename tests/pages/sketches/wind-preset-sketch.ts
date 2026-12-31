// The readers of the wind, over changes of preset that make the wind's grid again.
//
// `?readers=plants` puts two readers on black: a white strip that sways, on the left, and a patch of
// grass, on the right. The air blows evenly to the right, so both lean by the same amount at every
// preset. `?readers=water` looks down on a lake that is flat but for the short crests that the air
// raises on it, which `windRipple` asks for. A broad glint of the sun lies over the lake, and the
// crests break it up, so the picture's contrast says how fast the air is that the water reads.
//
// On 'set-preset' the sketch switches the preset, and answers once the readers have had some frames.
// On 'push' it shoves the air at each reader from then on, which only the grid holds.
import { defineSketch, type QualityPreset } from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import { createWater } from '@null3d/water';
import { createWind } from '@null3d/wind';
import { createSway } from '../../../examples/lib/sway';

/** Whether the water reads the wind in place of the plants. */
const WATER = new URL(import.meta.url).searchParams.get('readers') === 'water';
/** The frames that the readers get before the sketch answers. */
const FRAMES = 3;
/**
 * The x of each reader, in meters: the strip and the grass, and the middle of each half of the
 * lake. The strip stands near the left edge, so its leaning tip has room to move within the left
 * half of the picture.
 */
const READERS = { plants: [-3, 1], water: [-1.8, 1.8] } as const;
/**
 * The speed of the air in meters a second. The plants stand in nearly still air, so their reading
 * stays steady over a change of preset while a push bends them far. The water's crests grow with
 * the speed up to 6.
 */
const SPEED = WATER ? 3 : 0.25;
/**
 * The radius of a push, in meters, and how far from a reader it stands, where it is strongest. Its
 * strength speeds the air up there several meters a second, which the grid takes in slowly, over
 * more than a second of air.
 */
const PUSH = { radius: 4, away: 2.8, strength: -60 };

export default defineSketch(async (ctx) => {
	const { scene, geometry, post, quality, page } = ctx;
	scene.setBackground('#000000');
	post.set({ toneMapping: 'none' });
	// What the heavier presets add to a picture beside the wind takes a software GPU most of the
	// page's time, and no reader here needs it.
	quality.set({
		governor: false,
		bounceRays: 0,
		aoScale: 0,
		contactShadowSteps: 0,
		subsurfaceSamples: 0,
		bloom: false,
	});
	const camera = WATER
		? scene.createOrthographicCamera({ height: 4, position: [0, 8, 4], target: [0, 0, 0] })
		: scene.createPerspectiveCamera({ fov: 40, position: [0, 1, 5], target: [0, 1, 0] });
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, {
		camera,
		box: 64,
		air: { gustStrength: 0, swirl: 0, pushRadius: PUSH.radius },
	});
	wind.setBase(SPEED, 0);
	const readers = WATER ? await addWater() : await addPlants();

	async function addPlants() {
		scene.createAmbientLight({ intensity: 6 });
		const sway = createSway(ctx, { wind });
		scene.createMesh({
			mesh: geometry.plane({ width: 0.2, height: 2, heightSegments: 8 }),
			// The sway is larger than a demo's and weighs height evenly, so the bend moves the tip
			// far enough that a push stands well above the noise.
			material: sway.material({ sway: 0.4, stiffness: 1, height: 1, vertexColors: false }),
			position: [READERS.plants[0], 1, 0],
		});
		const grass = await createGrass(ctx, {
			height: () => 0,
			area: { x: READERS.plants[1], z: 0, size: 1 },
			count: 300,
			seed: 5,
			wind: wind.field,
			sway: 0.09,
		});
		return () => {
			sway.update();
			grass.setWindLayer(wind.field);
		};
	}

	async function addWater() {
		// The flat lake would mirror the sun a little to the side of the camera.
		scene.createDirectionalLight({ direction: [-0.465, -0.764, 0.447], intensity: 20 });
		const surface = createWater(ctx, {
			shapes: {
				kind: 'lake',
				shore: [
					[-8, -6],
					[8, -6],
					[8, 6],
					[-8, 6],
				],
			},
			ripple: 0,
			waveAmplitude: 0,
			windRipple: 3,
			wind: wind.field,
			material: { roughness: 0.5 },
		});
		return () => surface.update();
	}

	let left = 0;
	let answer: (() => void) | undefined;
	let pushing = false;
	/** Resolves once the readers have had their frames. */
	const frames = () =>
		new Promise<void>((resolve) => {
			left = FRAMES;
			answer = resolve;
		});
	page.onMessage(async (name, data) => {
		if (name === 'set-preset') {
			const old = wind.field.texture;
			await quality.setPreset(data as QualityPreset);
			await frames();
			const newTexture = old !== wind.field.texture;
			page.post('ready', { preset: quality.preset, newTexture, box: wind.field.size });
		} else if (name === 'push') {
			pushing = true;
		}
	});
	const place: [number, number] = [0, 0];
	return {
		onUpdate() {
			if (pushing)
				for (const x of WATER ? READERS.water : READERS.plants) {
					place[0] = x;
					place[1] = PUSH.away;
					wind.push(place, PUSH.strength);
				}
			wind.update();
			readers();
			if (left > 0 && --left === 0) answer?.();
		},
	};
});
