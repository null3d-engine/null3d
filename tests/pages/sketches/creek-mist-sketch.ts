// Creek's sea of cloud alone, round a plain pillar that stands where the cliff does, from the
// showcase's opening view. The mist at the pillar's foot takes the cloud's shortest steps. The
// clouds load at run time, so the test pages' program does not take the demo's own types and
// compiler options.
import { defineSketch, type SketchContext } from '@null3d/engine';

type Triple = readonly [number, number, number];

/** The part of the showcase's cloud module that this sketch calls. */
interface CloudModule {
	createClouds(
		context: SketchContext,
		preset: 'low',
		options: { clock: number },
	): Promise<{
		update(air: Triple, light: { toward: Triple; color: Triple }, sunToward: Triple): void;
	}>;
}

/** The camera's place, the point it looks at, and its angle, as the showcase opens. */
const VIEW = { position: [22.2, 15.2, 45.9], target: [7.7, 0.2, 16], fov: 45 } as const;
/** The pillar: about as wide as the cliff, from over the sea of cloud down through its floor. */
const PILLAR = { radius: 25, height: 44 } as const;

export default defineSketch(async (context) => {
	const { scene, geometry, materials } = context;
	scene.setBackground('#8f96a3');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: VIEW.fov,
			near: 0.05,
			far: 2000,
			layers: 0xffffffff,
			position: VIEW.position,
			target: VIEW.target,
		}),
	);
	scene.createMesh({
		mesh: geometry.cylinder({
			radiusTop: PILLAR.radius,
			radiusBottom: PILLAR.radius,
			height: PILLAR.height,
			radialSegments: 48,
		}),
		material: materials.unlit({ color: '#2a2622' }),
		position: [0, -PILLAR.height / 2, 0],
	});
	const address = new URL('../../../examples/showcase/creek/clouds.ts', import.meta.url).href;
	const { createClouds } = (await import(/* @vite-ignore */ address)) as CloudModule;
	const clouds = await createClouds(context, 'low', { clock: 0 });
	const toward: Triple = [0.4, 0.8, 0.45];
	clouds.update([0.6, 0.62, 0.66], { toward, color: [3, 2.8, 2.5] }, toward);
});
