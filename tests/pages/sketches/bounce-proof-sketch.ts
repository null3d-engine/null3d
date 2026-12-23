// The bounce light proof: a street and a valley, each lit by a sun and a gradient sky, with a light
// probe grid that a tool baked on the CPU. ?place names the scene, ?hour the sun, ?grid the bake
// and ?view a second camera.
import { bakeProbes, defineSketch, LightProbeGridData, type QueryTarget } from '@null3d/engine';
import {
	HOURS,
	type ProbeBox,
	STREET,
	STREET_PROBES,
	skyRadiance,
	sunDirection,
	type Triple,
	VALLEY_HALF,
	VALLEY_PROBES,
	valleyColor,
	valleyHeight,
	valleyNormal,
} from './bounce-proof-scene';

const params = new URL(import.meta.url).searchParams;
const place = params.get('place') ?? 'street';
const hour = HOURS.find((h) => h.name === (params.get('hour') ?? 'high')) ?? HOURS[0]!;

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		quality.set({ bounceRays: 0 });
		const colors = new Map<QueryTarget, Triple>();
		const [width, height] = [128, 64];
		const data = new Float32Array(width * height * 4);
		const light: Triple = [0, 0, 0];
		for (let j = 0; j < height; j++)
			for (let i = 0; i < width; i++) {
				skyRadiance(hour, Math.cos((Math.PI * (j + 0.5)) / height), light);
				data.set([...light, 1], (j * width + i) * 4);
			}
		const environment = await assets.environmentFromData({ width, height, data });
		scene.setEnvironment(environment);
		scene.setBackground(environment);
		const toSun = sunDirection(hour);
		const most = Math.max(...hour.sun);
		const valley = place === 'valley';
		scene.createDirectionalLight({
			direction: [-toSun[0], -toSun[1], -toSun[2]],
			color: hour.sun.map((v) => v / most) as Triple,
			intensity: most,
			castShadows: true,
			shadow: { distance: valley ? 320 : 90 },
		});
		post.set({ exposure: hour.name === 'high' ? 0.75 : 1.6 });
		const view = params.get('view');
		if (valley) {
			scene.setActiveCamera(
				scene.createPerspectiveCamera({ fov: 55, position: [-62, 16, -14], target: [10, 12, 22] }),
			);
			const n = 241;
			const positions = new Float32Array(n * n * 3);
			const normals = new Float32Array(n * n * 3);
			const colors = new Float32Array(n * n * 3);
			const indices = new Uint32Array((n - 1) * (n - 1) * 6);
			let q = 0;
			for (let j = 0; j < n; j++)
				for (let i = 0; i < n; i++) {
					const x = -VALLEY_HALF + (i * 2 * VALLEY_HALF) / (n - 1);
					const z = -VALLEY_HALF + (j * 2 * VALLEY_HALF) / (n - 1);
					const at = (j * n + i) * 3;
					const normal = valleyNormal(x, z);
					positions.set([x, valleyHeight(x, z), z], at);
					normals.set(normal, at);
					colors.set(valleyColor(normal[1]), at);
					if (i + 1 < n && j + 1 < n) {
						const a = j * n + i;
						indices.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], q);
						q += 6;
					}
				}
			scene.createMesh({
				mesh: geometry.fromArrays({ positions, normals, colors, indices }),
				material: materials.standard({ color: [1, 1, 1], roughness: 1, vertexColors: true }),
				castShadows: true,
				receiveShadows: true,
			});
		} else {
			scene.setActiveCamera(
				view === 'passage'
					? scene.createPerspectiveCamera({
							fov: 60,
							position: [0.6, 1.7, -3],
							target: [-0.1, 1.6, 9],
						})
					: scene.createPerspectiveCamera({
							fov: 60,
							position: [-17, 1.9, -2.6],
							target: [0, 2.8, 3.4],
						}),
			);
			for (const box of STREET) {
				const house = scene.createMesh({
					mesh: geometry.box({ width: box.size[0], height: box.size[1], depth: box.size[2] }),
					material: materials.standard({ color: box.color, roughness: 1 }),
					position: box.at,
					castShadows: true,
					receiveShadows: true,
				});
				colors.set(house, box.color);
			}
		}
		const grid = params.get('grid');
		if (!grid) return {};
		if (grid === 'live') {
			const box = valley ? VALLEY_PROBES : STREET_PROBES;
			const start = performance.now();
			const baked = bakeProbes(scene, {
				box,
				spacing: box.spacing,
				liveBounce: true,
				albedo: (object, _, normal) =>
					valley ? valleyColor(normal[1] as number) : object ? colors.get(object) : undefined,
			}).finish();
			console.warn(`bake of ${baked.validity.length} probes: ${performance.now() - start} ms`);
			scene.setLightProbeGrid({
				texture: baked.toTexture(textures),
				origin: baked.origin,
				spacing: baked.spacing,
				counts: baked.counts,
				liveBounce: baked.liveBounce,
			});
			return {};
		}
		const box: ProbeBox = valley ? VALLEY_PROBES : STREET_PROBES;
		const answer = await fetch(
			`/tests/pages/bounce-proof-grids/${place}-${hour.name}-${grid}.json`,
		);
		const baked = (await answer.json()) as {
			coefficients: number[];
			validity: number[];
			sky: number[];
		};
		const counts = [0, 1, 2].map(
			(k) => Math.round((box.max[k]! - box.min[k]!) / box.spacing[k]!) + 1,
		) as Triple;
		const probes = new LightProbeGridData(
			new Float32Array(box.min),
			new Float32Array(box.spacing),
			counts,
			new Float32Array(baked.coefficients),
			new Float32Array(baked.validity),
			new Float32Array(baked.sky),
		);
		scene.setLightProbeGrid({
			texture: probes.toTexture(textures),
			origin: probes.origin,
			spacing: probes.spacing,
			counts: probes.counts,
		});
		return {};
	},
);
