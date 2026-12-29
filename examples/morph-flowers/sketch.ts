// Morph targets: a bed of tulips that open in a wave in the morning sun. Each head is a mesh made
// with geometry.fromArrays: six cupped petals, closed into a bud. One morph target, "Open", holds
// how each vertex moves, how its normal turns and how its color changes from a green-tinted bud to
// the full color. The tulips of a color share one mesh, and setMorphWeight sets each one's weight.
// The bed and the garden round it are in bed.ts.
import { defineSketch, type MeshOptions, math, timeOfDay, vec3 } from '@null3d/engine';
import { grounded, interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createBed, SOIL, tulipLeaf, tulipPlaces } from './bed';

/** Petals per head, the grid of each petal, and a petal's length and width, in metres. */
const [PETALS, ACROSS, ALONG, LENGTH, WIDTH] = [6, 8, 14, 0.085, 0.06];
/** The petals' colors as linear values, three at a time: red, yellow, white, purple and orange. */
const HUES = [0.8, 0.03, 0.06, 0.95, 0.65, 0.04, 0.9, 0.88, 0.82, 0.45, 0.05, 0.6, 1, 0.25, 0.02];
/** The bud's green, and the tulips along and across the bed. */
const [BUD, ROWS, COLUMNS] = [[0.1, 0.3, 0.05], 6, 12] as const;

/** The point of petal `p` at (u, v), with u across it from -1 to 1 and v from its base to its tip. */
function petal(out: number[], p: number, u: number, v: number, open: number): number[] {
	// The petal's spine leans out more as it rises, and far more when the tulip opens.
	let [r, y] = [0.006 - (p % 2) * 0.002, 0];
	for (let i = 0; i < 8; i++) {
		const lean = math.lerp(-0.3, 0.15, open) + math.lerp(0.6, 1.1, open) * ((i + 0.5) / 8) * v;
		r += (Math.sin(lean) * LENGTH * v) / 8;
		y += (Math.cos(lean) * LENGTH * v) / 8;
	}
	// The petal is widest past its middle, and cupped: its edges curl in toward the axis.
	const width = WIDTH * Math.sin(Math.PI * (0.1 + 0.82 * v)) ** 0.7;
	r += (1 - u * u) * width * math.lerp(0.25, 0.1, open);
	const [x, phi] = [u * width * 0.5, (p / PETALS) * 2 * Math.PI];
	const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
	return vec3.set(out, r * cos - x * sin, y, r * sin + x * cos);
}

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, post, time } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(8.6, { heading: -2.5, model: 'physical' });
	scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.35 } });
	const skyLight = assets.skyEnvironment();
	scene.setFog({ color: day.fog.color, density: 0.006, sunGlow: day.fog.sunGlow });
	post.set({
		exposure: day.exposure * 1.9,
		bloom: { intensity: 0.12, threshold: 1 },
		ao: { radius: 0.15 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.25,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 14, angularSize: 0.0093 },
	});
	const lens = { fov: 35, near: 0.05, far: 900, position: [0.5, 0.72, 1.85] } as const;
	const camera = scene.createPerspectiveCamera(lens);
	camera.lookAt(0, 0.3, -0.2);
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target: [0, 0.3, -0.2],
		groundY: 0.35,
		...grounded(4),
	});
	const garden = await createBed(ctx, camera);

	// The head in the bud and in the open flower, with normals from each petal's nearby points.
	const count = PETALS * (ACROSS + 1) * (ALONG + 1);
	const [closed, opened, normals, turned] = [0, 1, 2, 3].map(() => new Float32Array(count * 3));
	const [a, b, c, n] = [vec3.create(), vec3.create(), vec3.create(), vec3.create()];
	const indices: number[] = [];
	for (let p = 0, k = 0; p < PETALS; p++)
		for (let j = 0; j <= ALONG; j++)
			for (let i = 0; i <= ACROSS; i++, k++) {
				const [u, v] = [(2 * i) / ACROSS - 1, j / ALONG];
				const [up, down] = [Math.min(1, v + 0.01), Math.max(0, v - 0.01)];
				for (const pose of [0, 1]) {
					(pose ? opened : closed).set(petal(a, p, u, v, pose), k * 3);
					vec3.sub(a, petal(a, p, u + 0.01, v, pose), petal(b, p, u - 0.01, v, pose));
					vec3.sub(b, petal(b, p, u, up, pose), petal(c, p, u, down, pose));
					(pose ? turned : normals).set(vec3.normalize(n, vec3.cross(n, b, a)), k * 3);
				}
				if (i < ACROSS && j < ALONG)
					indices.push(k, k + 1, k + ACROSS + 1, k + 1, k + ACROSS + 2, k + ACROSS + 1);
			}
	const [moved, bent] = [opened.map((v, i) => v - closed[i]), turned.map((v, i) => v - normals[i])];
	// One mesh per color: the bud is green at the base and tinted toward its color at the tip.
	const heads = [0, 3, 6, 9, 12].map((hue) => {
		const tip = (i: number) => closed[i - (i % 3) + 1] / LENGTH;
		const own = (i: number) => HUES[hue + (i % 3)];
		const colors = closed.map((_, i) => math.lerp(BUD[i % 3], own(i), 0.3 + 0.4 * tip(i)));
		const full = colors.map((value, i) => own(i) * (0.75 + 0.25 * tip(i)) - value);
		const morphTargets = { positions: [moved], normals: [bent], colors: [full], names: ['Open'] };
		return geometry.fromArrays({ positions: closed, normals, colors, indices, morphTargets });
	});

	const part = (options: MeshOptions) =>
		scene.createMesh({ castShadows: true, receiveShadows: true, ...options });

	// The tulips: a stem, two leaves and a head, in a group that sways in the breeze.
	// Light passes through the petals in their own color, so each color has its own material.
	const petals = heads.map((_, k) =>
		materials.standard({
			vertexColors: true,
			roughness: 0.5,
			doubleSided: true,
			diffuseTransmission: 0.4,
			diffuseTransmissionColor: [HUES[k * 3], HUES[k * 3 + 1], HUES[k * 3 + 2]],
		}),
	);
	const green = materials.standard({ color: '#3f7a2a', roughness: 0.5 });
	const blade = materials.standard({
		color: '#4d7f45',
		roughness: 0.45,
		doubleSided: true,
		diffuseTransmission: 0.25,
		diffuseTransmissionColor: '#a6d84a',
	});
	const stalk = geometry.cylinder({ radiusTop: 0.0035, radiusBottom: 0.005, height: 1 });
	const leaf = geometry.fromArrays(tulipLeaf());
	const tulips = tulipPlaces(ROWS, COLUMNS).map(({ x, z, height }, t) => {
		const parent = scene.createGroup({ position: [x, SOIL, z], dynamic: true });
		const middle = [0, height / 2, 0] as const;
		part({ mesh: stalk, material: green, parent, position: middle, scale: [1, height, 1] });
		for (const side of [-1, 1]) {
			const turn = side * 1.3 + math.randFloat(-0.7, 0.7);
			const long = height * math.randFloat(0.75, 1.05);
			const rotation = [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)] as const;
			part({ mesh: leaf, material: blade, parent, rotation, scale: [long, long, long] });
		}
		const [mesh, material] = [heads[t % 5], petals[t % 5]];
		const head = part({ mesh, material, parent, position: [0, height, 0] });
		return { parent, head, x, z };
	});
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			view.update(dt);
			garden.update();
			const { point, steering } = view;
			const { now } = time;
			for (let i = 0; i < tulips.length; i++) {
				const { parent, head, x, z } = tulips[i];
				// A wave of opening crosses the bed, and the tulips near the pointer open too.
				const wave = math.smoothstep(Math.sin(now * 0.5 - x * 1.6 - z * 0.8), -0.4, 0.5);
				const near = 1 - math.smoothstep(Math.hypot(point[0] - x, point[2] - z), 0.15, 0.5);
				head.setMorphWeight(0, Math.max(wave, near * steering));
				const sway = 0.04 * Math.sin(now * 1.3 + x * 3);
				parent.setRotationEuler(sway, 0, 0.04 * Math.sin(now * 1.1 + z * 4));
			}
		},
	};
});
