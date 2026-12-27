// What a mirror floor shows of the things that depend on where the camera stands. ?show=lines is a
// helix with a width in meters, ?show=particles a dot that fades near the camera, ?show=lamp a wall
// seen edge-on under a spot light that projects stripes, and ?show=cloth a sheet between the camera
// and the floor, whose two sides take other light. ?show=fog, ?show=linear-fog, ?show=height-fog,
// ?show=air and ?show=thin-air are a ceiling of one color seen through fog, linear fog, fog that
// thins with height, the sky's air, and the sky's air where it thins with height. ?show=picture is a
// background made from a picture of one color, seen through fog. ?from=mirror draws the floor, and
// ?from=under leaves it out and puts the camera at its own mirror image. That camera sees the true
// reflection, upside down. ?from=lamp also leaves it out, and looks at the lit wall from the lamp's
// own place.
// ?ortho gives the camera no perspective, and turns it toward the floor's middle.
import { createCloth } from '@null3d/cloth';
import { type Camera, defineSketch, type SketchContext } from '@null3d/engine';
import { createParticles } from '@null3d/particles';

/** The camera's height over the floor, and its distance from the things it looks at, in meters. */
const HEIGHT = 1.5;
const AWAY = 3;
/** The height of the camera without perspective: every ray of its picture starts over the floor. */
const HIGH = 4;
/** The points of the helix, and its turns. */
const POINTS = 90;
const TURNS = 2;
/**
 * The texels across the lamp's picture. Its stripes are two texels wide and lie level, so one step
 * of blur makes them an even gray. The wall stands close to the camera and far from its mirror
 * image: from the mirror image's distance most stripes blur away, and from the camera's they stay.
 * It stands above the camera's height, so the picture under the horizon shows its reflection alone.
 */
const PICTURE = 128;

/** Where the lamp stands. It shines along +x, on a wall several meters away. */
const LAMP: [number, number, number] = [-5.2, HEIGHT + 0.4, 0.6];

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    return vec4f(textureSampleLevel(mirror, mirrorSampler, reflection_uv(clip, vec2f(0.0)), 0.0).rgb, 1.0);
}
`;

/** The height of the ceiling that the fog hides, in meters. */
const CEILING = HEIGHT + 1;
/** How fast the fog thins with height, and its density at the floor. */
const FALLOFF = 0.6;
const DENSITY = 0.08;

/** The kilometers of one unit where the air thins, and its fall in one unit: 1/e in 8 km. */
const KILOMETERS = 2;
const AIR_FALLOFF = KILOMETERS / 8;

/** The density between two heights of something that thins by `falloff`, added up over the climb. */
const climb = (from: number, to: number, falloff: number): number =>
	(Math.exp(-falloff * from) - Math.exp(-falloff * to)) / falloff;

/**
 * How much denser the haze must be for the camera under the floor. The way over the mirror runs down
 * from the camera to the floor and up to the ceiling, so it meets thinner haze than the way from
 * under the floor. At one height, one factor of the density makes the two alike.
 */
const folded = (falloff: number): number =>
	(climb(0, HEIGHT, falloff) + climb(0, CEILING, falloff)) / climb(-HEIGHT, CEILING, falloff);

/** Builds a level ceiling of one color, which no light changes. */
function ceiling({ scene, geometry, materials }: SketchContext): void {
	const slab = scene.createMesh({
		mesh: geometry.plane({ width: 200, height: 200 }),
		material: materials.unlit({ color: '#c04010' }),
		position: [0, CEILING, 0],
	});
	slab.setRotationEuler(Math.PI / 2, 0, 0);
}

/** What each picture shows, and its step in each frame. */
const SHOWS: Record<
	string,
	(ctx: SketchContext, camera: Camera, under: boolean) => Promise<(() => void) | undefined>
> = {
	async lines({ scene }) {
		const positions = new Float32Array(POINTS * 3);
		for (let i = 0; i < POINTS; i++) {
			const t = i / (POINTS - 1);
			const angle = t * TURNS * Math.PI * 2;
			positions.set([Math.cos(angle) * 1.2, 2 + t, Math.sin(angle) * 1.2], i * 3);
		}
		await scene.createLines({ positions, color: '#40e0c0', width: 0.08, worldUnits: true });
		return undefined;
	},
	async particles(ctx) {
		const dots = await createParticles(ctx, {
			position: [0, HEIGHT + 1, 0],
			rate: 2,
			lifetime: [20, 20],
			shape: { type: 'sphere', radius: 0 },
			speed: 0,
			size: [1, 1],
			colors: ['#808080', '#808080'],
			nearFade: 4,
		});
		return () => dots.update();
	},
	async lamp({ scene, geometry, materials }) {
		const data = new Uint8Array(PICTURE * PICTURE * 4);
		for (let i = 0; i < PICTURE * PICTURE; i++) {
			const row = Math.floor(i / PICTURE);
			const light = (row & 3) === 1 || (row & 3) === 2 ? 255 : 0;
			data.set([light, light, light, 255], i * 4);
		}
		scene.createMesh({
			mesh: geometry.box({ width: 0.02, height: 0.7, depth: 1 }),
			material: materials.standard({ color: '#ffffff', roughness: 1 }),
			position: [0.8, LAMP[1], LAMP[2]],
		});
		scene.createSpotLight({
			position: LAMP,
			direction: [1, 0, 0],
			range: 20,
			angle: 0.6,
			intensity: 40,
			map: { width: PICTURE, height: PICTURE, data },
		});
		return undefined;
	},
	async fog(ctx) {
		ceiling(ctx);
		ctx.scene.setFog({ color: '#4080c0', density: DENSITY });
		return undefined;
	},
	async 'linear-fog'(ctx) {
		ceiling(ctx);
		// The fog starts before the floor and still lets the ceiling through, so both stretches count.
		ctx.scene.setFog({ color: '#4080c0', curve: 'linear', near: 1, far: 16 });
		return undefined;
	},
	async 'height-fog'(ctx, _camera, under) {
		ceiling(ctx);
		ctx.scene.setFog({
			color: '#4080c0',
			density: DENSITY * (under ? folded(FALLOFF) : 1),
			heightFalloff: FALLOFF,
		});
		return undefined;
	},
	async picture({ scene, textures }, camera) {
		// The far plane stands close, so the way to the floor is a large part of the way to it.
		camera.setNearFar(0.1, 30);
		const data = new Uint8Array(4 * 4 * 4);
		for (let i = 0; i < data.length; i += 4) data.set([192, 64, 16, 255], i);
		scene.setBackground(textures.fromData({ width: 4, height: 4, data, colorSpace: 'srgb' }));
		scene.setFog({ color: '#4080c0', curve: 'exp2', density: 0.03, background: 1 });
		return undefined;
	},
	async air(ctx) {
		ceiling(ctx);
		// The sun overhead lights the air alike along a way up and a way down.
		ctx.scene.setBackground({
			atmosphere: { sunPosition: [0, 1, 0], haze: 0, cloudCoverage: 0, aerialPerspective: 2000 },
		});
		return undefined;
	},
	async 'thin-air'(ctx, _camera, under) {
		ceiling(ctx);
		// One unit is so long that the air thins between the floor and the ceiling. No sun lights the
		// air, so it only dims the ceiling, and no haze leaves one falloff.
		ctx.scene.setBackground({
			atmosphere: {
				sunIntensity: 0,
				haze: 0,
				cloudCoverage: 0,
				metersPerUnit: KILOMETERS * 1000,
				altitude: 2 * HEIGHT * KILOMETERS * 1000,
				aerialPerspective: 4 * (under ? folded(AIR_FALLOFF) : 1),
			},
		});
		return undefined;
	},
	async cloth(ctx, camera) {
		const { scene } = ctx;
		// The light comes from below, so the camera's own side of the sheet stays black.
		scene.createDirectionalLight({ direction: [0.3, 1, -0.2], intensity: 3 });
		const cloth = createCloth(ctx, { camera, air: { speed: 0 } });
		cloth.sheet({
			corners: [
				[-1, HEIGHT - 0.5, -1],
				[1, HEIGHT - 0.5, -1],
				[1, HEIGHT - 1, 1],
				[-1, HEIGHT - 1, 1],
			],
			pins: 'topBottom',
			pegs: false,
			color: '#d07040',
			through: 0,
			exposure: 0,
			castShadows: false,
		});
		return () => cloth.update();
	},
};

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials, textures, render } = ctx;
	const params = new URL(import.meta.url).searchParams;
	const from = params.get('from');
	const height = from === 'under' ? -HEIGHT : HEIGHT;
	scene.setBackground('#000000');
	const camera = params.has('ortho')
		? scene.createOrthographicCamera({
				height: 8,
				position: [0, from === 'under' ? -HIGH : HIGH, AWAY],
				target: [0, 0, 0],
			})
		: scene.createPerspectiveCamera({
				fov: 120,
				position: from === 'lamp' ? LAMP : [0, height, AWAY],
				target: from === 'lamp' ? [0, LAMP[1], LAMP[2]] : [0, height, 0],
			});
	scene.setActiveCamera(camera);
	if (from === 'mirror') {
		const pass = render.addPass({
			kind: 'reflection',
			writes: 'mirror',
			scale: 1,
			plane: { point: [0, 0, 0] },
		});
		const floor = scene.createMesh({
			// A 20 m plane covers the view and keeps the clipped triangle small: SwiftShader
			// interpolates the 200 m plane's clip position off by several pixels.
			mesh: geometry.plane({ width: 20, height: 20 }),
			material: materials.shader({
				wgsl: mirrorWgsl,
				textures: { mirror: textures.fromPass(pass) },
			}),
		});
		floor.setRotationEuler(-Math.PI / 2, 0, 0);
	}
	const step = await SHOWS[params.get('show') ?? 'lines']?.(ctx, camera, from === 'under');
	return { onUpdate: () => step?.() };
});
