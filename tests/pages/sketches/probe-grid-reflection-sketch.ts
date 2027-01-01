// Smooth surfaces beside walls, lit by the environment and a light probe grid.
//
// By default, a metal box stands in the light of the built-in room, in a deep street of red walls.
// The two faces toward the camera mirror what stands to its left and right, so both mirror a wall.
// ?view=open leaves the walls out, so both mirror the environment over open ground.
//
// The other views stand under an even sky, so each difference in a reflection comes from the grid.
// ?view=ball draws a metal ball in front of one wall, and ?view=puddle draws still water in a narrow
// lane, seen from above. ?probe adds a reflection probe in the lane, and ?rough sets the roughness of
// the water, as rough as dry ground.
//
// ?grid=plain and ?grid=live light the scene with a light probe grid, and without ?grid the
// environment lights it alone.
import { bakeProbes, defineSketch, type QueryTarget } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
/** The layer of what the bake counts, and the layer of the smooth surfaces. */
const SURROUNDINGS = 1;
const SUBJECT = 2;

type Color = readonly [number, number, number];
type Point = readonly [number, number, number];

interface View {
	readonly eye: Point;
	readonly target: Point;
	/** The walls: the color, the size and the center of each. */
	readonly walls: readonly (readonly [Color, Point, Point])[];
	/** The corners of the box that the grid's probes fill. */
	readonly probes: { readonly min: Point; readonly max: Point };
}

const STREET: View = {
	eye: [0, 1.2, 4],
	target: [0, 1.2, 0],
	walls: [-3, 3].map((x) => [
		[0.8, 0.2, 0.2],
		[2, 12, 60],
		[x, 6, 0],
	]),
	probes: { min: [-1.5, 0.5, -8], max: [1.5, 6.5, 8] },
};
const GRAY: Color = [0.4, 0.4, 0.4];
const VIEWS: Record<string, View> = {
	street: STREET,
	open: { ...STREET, walls: [] },
	ball: {
		eye: [0, 1.4, 3.4],
		target: [0, 1, 0.8],
		walls: [[GRAY, [30, 6, 2], [0, 3, -1]]],
		probes: { min: [-7, 0.5, -10], max: [7, 8.5, 10] },
	},
	puddle: {
		eye: [0, 2.6, 4],
		target: [0, 0, 2.4],
		walls: [-2.5, 2.5].map((x) => [GRAY, [2, 6, 40], [x, 3, 0]]),
		probes: { min: [-7, 0.5, -10], max: [7, 8.5, 10] },
	},
};

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		const name = params.get('view') ?? 'street';
		const view = VIEWS[name] ?? STREET;
		if (view.probes === STREET.probes) {
			scene.setEnvironment(await assets.builtinEnvironment('room'), { intensity: 0.4 });
			scene.setBackground('#000000');
		} else {
			const [width, height] = [64, 32];
			const data = new Float32Array(width * height * 3).fill(0.4);
			const sky = await assets.environmentFromData({ width, height, data });
			scene.setEnvironment(sky);
			scene.setBackground(sky);
		}
		quality.set({ contactShadowSteps: 0, bounceRays: 0 });
		post.set({ toneMapping: 'none' });
		const camera = scene.createPerspectiveCamera({
			fov: 30,
			position: [...view.eye],
			target: [...view.target],
		});
		camera.setLayers(SURROUNDINGS | SUBJECT);
		scene.setActiveCamera(camera);

		const colors = new Map<QueryTarget, Color>();
		const box = (color: Color, size: Point, position: Point) => {
			const object = scene.createMesh({
				mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
				material: materials.standard({ color: [...color], roughness: 1, specularIntensity: 0 }),
				position: [...position],
			});
			colors.set(object, color);
		};
		box([0.25, 0.25, 0.25], [80, 2, 80], [0, -1, 0]);
		for (const wall of view.walls) box(...wall);

		const metal = materials.standard({
			color: [1, 1, 1],
			metalness: 1,
			roughness: Number(
				params.get('rough') ?? (name === 'ball' || name === 'puddle' ? 0.05 : 0.15),
			),
		});
		const subject =
			name === 'ball'
				? scene.createMesh({
						mesh: geometry.sphere({ radius: 0.5, widthSegments: 128, heightSegments: 64 }),
						material: metal,
						position: [0, 1, 0.8],
					})
				: name === 'puddle'
					? scene.createMesh({
							mesh: geometry.box({ width: 2.4, height: 0.02, depth: 12 }),
							material: metal,
							position: [0, 0, 1],
						})
					: scene.createMesh({
							mesh: geometry.box({ width: 0.8, height: 0.8, depth: 0.8 }),
							material: metal,
							position: [0, 1.2, 0],
							// An eighth of a turn about the vertical axis, as a quaternion.
							rotation: [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)],
						});
		subject.setLayers(SUBJECT);
		if (params.has('probe'))
			scene.createReflectionProbe({
				box: { min: [-1.5, 0, -8], max: [1.5, 6, 8] },
				layers: SURROUNDINGS,
			});

		const kind = params.get('grid');
		if (kind === null) return {};
		const grid = bakeProbes(scene, {
			box: { min: [...view.probes.min], max: [...view.probes.max] },
			samples: 256,
			distance: 100,
			layers: SURROUNDINGS,
			liveBounce: kind === 'live',
			// One bounce, so this picture holds what the page shows and not the light of later bounces.
			bounces: 1,
			albedo: (object) => (object ? colors.get(object) : undefined),
		}).finish();
		scene.setLightProbeGrid({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
		});
		return {};
	},
);
