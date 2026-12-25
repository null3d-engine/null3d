// What a mirror floor shows of the things that depend on where the camera stands. ?show=lines is a
// helix with a width in meters, ?show=particles a dot that fades near the camera, ?show=lamp a wall
// under a spot light that projects fine stripes, and ?show=cloth a level sheet whose two sides take
// other light. ?from=mirror draws the floor, and ?from=under leaves it out and puts the camera at
// its own mirror image. That camera sees the true reflection, upside down.
import { createCloth } from '@null3d/cloth';
import { type Camera, defineSketch, type SketchContext } from '@null3d/engine';
import { createParticles } from '@null3d/particles';

/** The camera's height over the floor, and its distance from the things it looks at, in meters. */
const HEIGHT = 1.5;
const AWAY = 3;
/** The points of the helix, and its turns. */
const POINTS = 90;
const TURNS = 2;
/** The texels across the lamp's picture, and the texels in each stripe. */
const PICTURE = 256;
const STRIPE = 4;

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    return vec4f(textureSampleLevel(mirror, mirrorSampler, reflection_uv(clip, vec2f(0.0)), 0.0).rgb, 1.0);
}
`;

/** What each picture shows, and its step in each frame. */
const SHOWS: Record<
	string,
	(ctx: SketchContext, camera: Camera) => Promise<(() => void) | undefined>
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
			const light = Math.floor((i % PICTURE) / STRIPE) % 2 ? 255 : 0;
			data.set([light, light, light, 255], i * 4);
		}
		scene.createMesh({
			mesh: geometry.plane({ width: 6, height: 2 }),
			material: materials.standard({ color: '#ffffff', roughness: 1 }),
			position: [0, HEIGHT + 1.2, 0],
		});
		scene.createSpotLight({
			position: [0, HEIGHT + 1.2, 4],
			direction: [0, 0, -1],
			range: 20,
			angle: 0.6,
			intensity: 40,
			map: { width: PICTURE, height: PICTURE, data },
		});
		return undefined;
	},
	async cloth(ctx, camera) {
		const { scene } = ctx;
		scene.createDirectionalLight({ direction: [0.3, -1, -0.2], intensity: 3 });
		const cloth = createCloth(ctx, { camera, air: { speed: 0 } });
		cloth.sheet({
			corners: [
				[-1, HEIGHT + 0.8, -1],
				[1, HEIGHT + 0.8, -1],
				[1, HEIGHT + 0.6, 1],
				[-1, HEIGHT + 0.6, 1],
			],
			pins: 'corners',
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
	const under = params.get('from') === 'under';
	const height = under ? -HEIGHT : HEIGHT;
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 120,
		position: [0, height, AWAY],
		target: [0, height, 0],
	});
	scene.setActiveCamera(camera);
	if (!under) {
		const pass = render.addPass({
			kind: 'reflection',
			writes: 'mirror',
			scale: 1,
			plane: { point: [0, 0, 0] },
		});
		const floor = scene.createMesh({
			mesh: geometry.plane({ width: 80, height: 80 }),
			material: materials.shader({
				wgsl: mirrorWgsl,
				textures: { mirror: textures.fromPass(pass) },
			}),
		});
		floor.setRotationEuler(-Math.PI / 2, 0, 0);
	}
	const step = await SHOWS[params.get('show') ?? 'lines']?.(ctx, camera);
	return { onLateUpdate: () => step?.() };
});
