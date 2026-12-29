// Runs another sketch and measures the light in it: what the engine draws on white, matte cards, and
// what the tracer of tests/lib/light-tracer.ts finds there by following light through every bounce.
// ?demo= names the sketch module from the server's root, with its own query. The page
// tests/pages/light-reference.ts sends the plan in a 'measure' message and answers each 'capture'
// message with the frame's pixels.
//
// The order of the work: the scene runs until the page sends the plan, and then its updates stop,
// so the light holds still. The engine draws the view with the cards. Then it draws the scene around
// the eye under a plain white light and with every light off, and a white ball under the sky alone.
// From these the tracer knows each surface's color and glow and the sky's light.
import {
	type Camera,
	defineSketch,
	type Mesh,
	type PerspectiveCamera,
	type Scene,
	type SketchDefinition,
} from '@null3d/engine';
import * as C from '../../../packages/engine/src/generated/core';
import type { Light } from '../../../packages/engine/src/scene/scene';
import { makeRandom } from '../../lib/light-reference';
import type { LightScenePlan, LightSpot } from '../../lib/light-reference-scenes';
import {
	coverOf,
	cutsOff,
	fitSky,
	joinExposures,
	type LinearPicture,
	type Pose,
	pixelDirection,
	pixelOf,
	poseOf,
	type Rgb,
	SurfaceStore,
} from '../../lib/light-survey';
import { type TracedLight, traceLight } from '../../lib/light-tracer';
import type { CardLight, LightPicture, LightRequest, LightResult } from '../lib/light-request';
import {
	EngineLightScene,
	mirrorOf,
	mirrorShare,
	newHits,
	ObjectNumbers,
	readLights,
	type SceneHits,
} from '../lib/light-scene';
import { withMembers } from '../lib/with-members';

const path = new URL(import.meta.url).searchParams.get('demo');
if (!path?.startsWith('/'))
	throw new Error('Add ?demo= with the path of a sketch module from the server root.');
const inner = (
	(await import(/* @vite-ignore */ new URL(path, import.meta.url).href)) as {
		default: SketchDefinition;
	}
).default;

/** The layers of the cards and of the ball, which no scene here uses and no ray meets. */
const CARD_LAYER = 1 << 26;
const BALL_LAYER = 1 << 25;
const ALL_LAYERS = 0xffffffff;
/** How far a card stands off its surface, in meters. */
const CARD_GAP = 0.03;
/** The share of a card's side that a reading takes, so its edges stay out. */
const READ_SHARE = 0.5;
/** The frames that settle after a change of the lights, and before the engine's light is read. */
const FRAMES = { change: 3, light: 12 } as const;
/** The brightest exposure of a joined picture, and the steps between its captures. */
const BRIGHTEST = 4;
const EXPOSURE_STEP = 16;
const EXPOSURES = 3;
/** The least share of a card that the eye must see, which leaves room for the capture's 8 bits. */
const CARD_SEEN = 0.97;
/** The rays of one receiver between two progress notes. */
const CHUNK = 16_384;

/** The six ways that the survey looks from the eye. */
const AROUND: readonly Rgb[] = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 0, 1],
	[0, 0, -1],
	[0, 1, 0],
	[0, -1, 0],
];

export default defineSketch(async (context) => {
	const { scene, page, post, quality, geometry, materials, assets } = context;
	let camera: PerspectiveCamera | undefined;
	/** The last calls of the scene's sky and probe grid, which the survey takes out and puts back. */
	const set: {
		environment: Parameters<Scene['setEnvironment']>;
		background: Parameters<Scene['setBackground']>;
		grid: Parameters<Scene['setLightProbeGrid']>;
	} = { environment: [null], background: ['#000000'], grid: [null] };
	const members: Partial<Scene> = {
		setActiveCamera(active: Camera) {
			camera = active as PerspectiveCamera;
			scene.setActiveCamera(active);
		},
		setEnvironment(...call: Parameters<Scene['setEnvironment']>) {
			set.environment = call;
			scene.setEnvironment(...call);
		},
		setBackground(...call: Parameters<Scene['setBackground']>) {
			set.background = call;
			scene.setBackground(...call);
		},
		setLightProbeGrid(...call: Parameters<Scene['setLightProbeGrid']>) {
			set.grid = call;
			scene.setLightProbeGrid(...call);
		},
		// Fog and the shade of clouds are no part of the light on a card.
		setFog() {},
		setCloudShadows() {},
	};
	// The lens of a scene bends its light into a picture. A measurement needs the light itself, so
	// only the ambient occlusion, which is a part of the engine's light, goes through.
	let ao: Parameters<typeof post.set>[0]['ao'];
	const lens = withMembers(post, {
		set(settings) {
			if (settings.ao !== undefined) ao = settings.ao;
		},
	});
	const plainLens = (exposure: number, shaded: boolean) =>
		post.set({
			toneMapping: 'none',
			exposure,
			autoExposure: false,
			localExposure: false,
			bloom: false,
			vignette: false,
			sharpen: false,
			dof: false,
			...(ao !== undefined && { ao: shaded ? ao : false }),
		});
	const callbacks =
		(await inner.setup(withMembers(context, { scene: withMembers(scene, members), post: lens }))) ??
		{};
	plainLens(1, true);

	let held = false;
	let frames = 0;
	const waiting: { until: number; go: () => void }[] = [];
	const pass = (count: number) =>
		new Promise<void>((go) => waiting.push({ until: frames + count, go }));
	const answers: ((data: { pixels: Uint8Array; width: number; height: number }) => void)[] = [];

	/**
	 * The frame's linear light, from captures at falling exposures. It stops at the first capture
	 * that cut no pixel off, since a darker one has nothing to add.
	 */
	const shoot = async (settle: number, shaded: boolean): Promise<LinearPicture> => {
		const captures: { exposure: number; pixels: Uint8Array }[] = [];
		let size = { width: 0, height: 0 };
		for (let k = 0; k < EXPOSURES; k++) {
			const exposure = BRIGHTEST / EXPOSURE_STEP ** k;
			plainLens(exposure, shaded);
			await pass(k === 0 ? settle : FRAMES.change);
			const frame = await new Promise<{ pixels: Uint8Array; width: number; height: number }>(
				(answer) => {
					answers.push(answer);
					page.post('capture');
				},
			);
			captures.push({ exposure, pixels: frame.pixels });
			size = { width: frame.width, height: frame.height };
			if (!cutsOff(frame.pixels)) break;
		}
		return joinExposures(captures, size.width, size.height);
	};

	const measure = async ({ plan, spot, paths, picture, seed }: LightRequest) => {
		const eye = camera;
		if (!eye) throw new Error('the sketch set no active camera');
		const view = poseOf(spot.eye, spot.target, spot.fov);
		const ownLayers = eye.getLayers();
		const drawn = ownLayers & ~plan.air;
		const look = (pose: Pose, fov: number, layers: number) => {
			const { eye: at, forward } = pose;
			eye.setFov(fov);
			eye.setPosition(at[0], at[1], at[2]);
			eye.lookAt(at[0] + forward[0], at[1] + forward[1], at[2] + forward[2]);
			eye.setLayers(layers);
		};
		const cards = standCards(plan, spot, view);

		// The engine's own light, with the screen's bounce light and without it.
		look(view, spot.fov, drawn | CARD_LAYER);
		page.post('progress', 'the engine draws its light');
		const engine = await shoot(FRAMES.light, true);
		const rays = quality.settings.bounceRays;
		let still: LinearPicture | undefined;
		if (rays > 0) {
			quality.set({ bounceRays: 0 });
			still = await shoot(FRAMES.light, true);
			quality.set({ bounceRays: rays });
		}
		const cardLight = cards.map(({ corners, name }) => {
			const read = (from: LinearPicture) => readCard(from, view, corners, name);
			return { engine: read(engine), withoutScreen: still && read(still) };
		});
		// A light reaches only a view that shares a layer with it.
		const burning = ([...scene.litLights] as Light[]).filter(
			(light) => (light.getLayers() & ownLayers) !== 0,
		);
		const lights = readLights(burning);

		// The sky's light alone, on a white ball far above everything.
		page.post('progress', 'the engine draws the sky on a ball');
		quality.set({ bounceRays: 0 });
		const lamps = dark([...scene.litLights] as Light[], (light) => !burning.includes(light));
		lamps.push(...dark(burning, (light) => !isEven(light)));
		const evens = burning.filter(isEven).map((light) => {
			const layers = light.getLayers();
			light.setLayers(layers | BALL_LAYER);
			return () => light.setLayers(layers);
		});
		scene.setLightProbeGrid(null);
		scene.setBackground('#000000');
		const sky = await readSky(look);

		// The colors and the glow of the surfaces, seen all around from the eye.
		const even = dark([...scene.litLights] as Light[], () => true);
		// An even white surround, whose light a mirror sends back too. At no intensity it stays in
		// place, so the surfaces keep the shader builds that the scene draws them with.
		const surround = await assets.environmentFromData({
			width: 4,
			height: 2,
			data: new Float32Array(4 * 2 * 3).fill(1),
		});
		const light = (even: number, around: number) => {
			white.setIntensity(even * Math.PI);
			scene.setEnvironment(surround, { intensity: around });
		};
		const white = scene.createHemisphereLight({
			skyColor: '#ffffff',
			groundColor: '#ffffff',
			intensity: Math.PI,
			layers: ALL_LAYERS,
		});
		const store = new SurfaceStore();
		const numbers = new ObjectNumbers();
		const random = makeRandom(seed);
		const traced = new EngineLightScene(scene, plan, numbers, store, { ...lights, sky }, random);
		const leaves = new Map<number, { crossed: number[]; covered: number[] }>();
		const poses = [
			view,
			...AROUND.map((way) =>
				poseOf(view.eye, [view.eye[0] + way[0], view.eye[1] + way[1], view.eye[2] + way[2]], 90),
			),
		];
		// A white card under the even light is white, unless something stands before it.
		light(1, 0);
		look(view, spot.fov, drawn | CARD_LAYER);
		const seen = await shoot(FRAMES.change, false);
		for (const { corners, name } of cards) {
			const share = Math.min(...readCard(seen, view, corners, name));
			if (share < CARD_SEEN)
				throw new Error(
					`Something stands before the card ${name}: the eye sees ${(100 * share).toFixed(0)}% of it. Move the card or the eye.`,
				);
		}
		let colors: LinearPicture | undefined;
		let glows: LinearPicture | undefined;
		for (const [k, pose] of poses.entries()) {
			page.post('progress', `the engine draws the colors, ${k + 1} of ${poses.length}`);
			look(pose, k === 0 ? spot.fov : 90, drawn);
			light(1, 0);
			const lit = await shoot(FRAMES.change, false);
			light(0, 1);
			const around = await shoot(FRAMES.change, false);
			light(0, 0);
			const glow = await shoot(FRAMES.change, false);
			if (k === 0) [colors, glows] = [lit, glow];
			survey(plan, pose, { lit, around, glow }, traced, numbers, store);
			if (plan.leaves === 0) continue;
			// The leaves alone, before black and before white: what the white adds comes through holes.
			eye.setLayers(plan.leaves);
			const before = await shoot(FRAMES.change, false);
			scene.setBackground('#ffffff');
			const behind = await shoot(FRAMES.change, false);
			scene.setBackground('#000000');
			countLeaves(plan, pose, before, behind, numbers, leaves);
		}
		const everyCrossed: number[] = [];
		const everyCovered: number[] = [];
		for (const [number, { crossed, covered }] of leaves) {
			traced.covers.set(number, coverOf(crossed, covered));
			everyCrossed.push(...crossed);
			everyCovered.push(...covered);
		}
		if (everyCrossed.length > 0) traced.cover = coverOf(everyCrossed, everyCovered);

		// The scene gets its own light back, so the page shows it while the tracer works.
		for (const undo of [...even, ...evens, ...lamps]) undo();
		scene.setEnvironment(...set.environment);
		scene.setBackground(...set.background);
		scene.setLightProbeGrid(...set.grid);
		quality.set({ bounceRays: rays });
		look(view, spot.fov, ownLayers);
		plainLens(1, true);

		const results: CardLight[] = [];
		for (const [k, card] of cards.entries()) {
			page.post('progress', `the tracer follows light to ${card.name}`);
			const place = [...card.point, ...card.normal];
			const parts: TracedLight[] = [];
			for (let done = 0; done < paths; done += CHUNK) {
				const some = Math.min(CHUNK, paths - done);
				parts.push(
					...traceLight(traced, place, {
						paths: some,
						seed: seed + 7919 * (k * 1000 + parts.length),
					}),
				);
				await pass(1);
			}
			const { engine: lit, withoutScreen } = cardLight[k] as (typeof cardLight)[number];
			results.push({
				name: card.name,
				point: card.point,
				normal: card.normal,
				engine: lit,
				...(withoutScreen && { withoutScreen }),
				...joinTraces(parts, paths),
			});
		}
		const found = [...store.found];
		const unknown = traced.unknown;
		const views =
			picture && colors && glows
				? await drawPicture(traced, plan, view, engine, colors, glows, picture, seed)
				: undefined;
		const result: LightResult = {
			cards: results,
			...(views && { picture: views }),
			sky: [...sky],
			suns: lights.suns.map(({ toward, color }) => ({ toward: [...toward], color: [...color] })),
			lamps: lights.lamps.length,
			found,
			unknown,
			...(leaves.size > 0 && { leafCover: traced.cover }),
			paths,
		};
		page.post('measured', result);
	};

	/** Turns the lights that `picks` names off, and returns the calls that turn them on again. */
	function dark(lights: readonly Light[], picks: (light: Light) => boolean): (() => void)[] {
		return lights.filter(picks).map((light) => {
			const intensity = light.intensityIn[0] as number;
			light.setIntensity(0);
			return () => light.setIntensity(intensity);
		});
	}

	/** Stands the spot's cards flat against the surfaces that its rays meet. */
	function standCards(plan: LightScenePlan, spot: LightSpot, view: Pose) {
		const mesh = geometry.box({ width: plan.card, height: plan.card, depth: 0.01 });
		// A smooth surface with no mirror part sends light on by Lambert's law under every light.
		const material = materials.standard({ color: '#ffffff', roughness: 0, specularIntensity: 0 });
		return Object.entries(spot.cards).map(([name, [r, u, f]]) => {
			const way = [0, 1, 2].map(
				(c) =>
					r * (view.right[c] as number) +
					u * (view.up[c] as number) +
					f * (view.forward[c] as number),
			);
			const length = Math.hypot(...way);
			const hits = newHits(1);
			scene.raycastBatchFaces(
				[...view.eye, ...way.map((v) => v / length)],
				{ layers: plan.solid >>> 0, maxDistance: plan.reach },
				hits,
				new Uint8Array(1),
			);
			if ((hits.distances[0] as number) < 0)
				throw new Error(`The ray of the card ${name} meets no surface. Point it at one.`);
			const normal = [...hits.normals] as Rgb;
			const point = [0, 1, 2].map(
				(c) => (hits.points[c] as number) + CARD_GAP * (normal[c] as number),
			) as Rgb;
			const pose = poseOf(point, [0, 1, 2].map((c) => point[c]! - normal[c]!) as Rgb, 90);
			const card = scene.createMesh({
				mesh,
				material,
				castShadows: false,
				receiveShadows: true,
				layers: CARD_LAYER,
			});
			card.setPose(point, turnOf(pose));
			const half = (plan.card / 2) * READ_SHARE;
			const face = [0, 1, 2].map((c) => (point[c] as number) + 0.005 * (normal[c] as number));
			const corners = [
				[-half, -half],
				[half, -half],
				[half, half],
				[-half, half],
			].map(
				([a, b]) =>
					[0, 1, 2].map(
						(c) =>
							(face[c] as number) +
							(a as number) * (pose.right[c] as number) +
							(b as number) * (pose.up[c] as number),
					) as Rgb,
			);
			return { name, mesh: card as Mesh, point, normal, corners };
		});
	}

	/** Draws a white ball under the sky from its six sides, and fits the sky's light to it. */
	async function readSky(look: (pose: Pose, fov: number, layers: number) => void) {
		const center: Rgb = [0, 5000, 0];
		const ball = scene.createMesh({
			mesh: geometry.sphere({ radius: 1, widthSegments: 96, heightSegments: 48 }),
			material: materials.standard({ color: '#ffffff', roughness: 0, specularIntensity: 0 }),
			position: center,
			castShadows: false,
			layers: BALL_LAYER,
		});
		const normals: number[] = [];
		const light: number[] = [];
		for (const [k, way] of AROUND.entries()) {
			const eye = [0, 1, 2].map((c) => (center[c] as number) - 4 * (way[c] as number)) as Rgb;
			const pose = poseOf(eye, center, 34);
			look(pose, 34, BALL_LAYER);
			const picture = await shoot(k === 0 ? FRAMES.light : FRAMES.change, false);
			const { width, height, rgb } = picture;
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++) {
					const [dx, dy, dz] = pixelDirection(pose, x, y, width, height);
					const along = 4 * (dx * way[0] + dy * way[1] + dz * way[2]);
					// Pixels near the ball's outline mix in the dark behind it.
					const inside = 0.85 - (16 - along * along);
					if (inside < 0) continue;
					const reach = along - Math.sqrt(1 - (16 - along * along));
					normals.push(reach * dx - 4 * way[0], reach * dy - 4 * way[1], reach * dz - 4 * way[2]);
					for (let c = 0; c < 3; c++) light.push(rgb[(y * width + x) * 3 + c] as number);
				}
		}
		ball.destroy();
		return fitSky(normals, light);
	}

	/** The rays of a picture's pixels, and what each meets on `layers`. */
	function pixelHits(pose: Pose, width: number, height: number, layers: number, reach: number) {
		const rays = new Float32Array(width * height * 6);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++)
				rays.set([...pose.eye, ...pixelDirection(pose, x, y, width, height)], (y * width + x) * 6);
		const hits = newHits(width * height);
		scene.raycastBatchFaces(
			rays,
			{ layers: layers >>> 0, maxDistance: reach },
			hits,
			new Uint8Array(width * height),
		);
		return { rays, hits };
	}

	/** Puts the color and the glow of each pixel's surface into the store. */
	function survey(
		plan: LightScenePlan,
		pose: Pose,
		{ lit, around, glow }: Record<'lit' | 'around' | 'glow', LinearPicture>,
		traced: EngineLightScene,
		numbers: ObjectNumbers,
		store: SurfaceStore,
	): void {
		const { width, height } = lit;
		const { rays, hits } = pixelHits(pose, width, height, plan.solid | plan.leaves, plan.reach);
		for (let y = 1; y < height - 1; y++)
			for (let x = 1; x < width - 1; x++) {
				const i = y * width + x;
				const object = hits.objects[i];
				if (!object || onEdge(hits, i, width)) continue;
				const number = numbers.of(object, hits.parts[i] as number);
				const nDotV = -[0, 1, 2].reduce(
					(sum, c) => sum + (rays[i * 6 + 3 + c] as number) * (hits.normals[i * 3 + c] as number),
					0,
				);
				const gloss = traced.glossOf(number, object, hits.parts[i] as number);
				const of = (from: LinearPicture, c: number) => from.rgb[i * 3 + c] as number;
				const own = [0, 1, 2].map((c) => of(glow, c)) as Rgb;
				// The surround lights the diffuse part as the even light does, so what it adds is the mirror's.
				const { mirror, grazing } = mirrorOf(
					own.map((_, c) => of(around, c) - of(lit, c)) as Rgb,
					gloss,
					nDotV,
				);
				const taken = mirrorShare(gloss.specular, grazing, gloss.roughness, nDotV);
				const color = own.map((light, c) =>
					Math.min(1, Math.max(0, of(lit, c) - light) / Math.max(1 - (taken[c] as number), 0.05)),
				) as Rgb;
				store.add(number, hits.points, hits.normals, i * 3, { color, glow: own, mirror, grazing });
			}
	}

	/** Counts, for each kind of leaf card, the cards behind a pixel and the share of it that shows leaves. */
	function countLeaves(
		plan: LightScenePlan,
		pose: Pose,
		before: LinearPicture,
		behind: LinearPicture,
		numbers: ObjectNumbers,
		leaves: Map<number, { crossed: number[]; covered: number[] }>,
	): void {
		const { width, height } = before;
		const { rays, hits } = pixelHits(pose, width, height, plan.leaves, plan.reach);
		const first = Int32Array.from(hits.objects, (object, i) =>
			object ? numbers.of(object, hits.parts[i] as number) : -1,
		);
		const crossed = new Int32Array(width * height);
		let on = [...first.keys()].filter((i) => (first[i] as number) >= 0);
		const at = hits.points.slice();
		for (let card = 0; card < 64 && on.length > 0; card++) {
			const further = new Float32Array(on.length * 6);
			for (const [k, i] of on.entries()) {
				crossed[i] = (crossed[i] as number) + 1;
				for (let c = 0; c < 3; c++) {
					const way = rays[i * 6 + 3 + c] as number;
					further[k * 6 + c] = (at[i * 3 + c] as number) + way * 2e-3;
					further[k * 6 + 3 + c] = way;
				}
			}
			const met = newHits(on.length);
			const options = { layers: plan.leaves >>> 0, maxDistance: plan.reach };
			scene.raycastBatchFaces(further, options, met, new Uint8Array(on.length));
			const next: number[] = [];
			for (const [k, i] of on.entries()) {
				if ((met.distances[k] as number) < 0) continue;
				for (let c = 0; c < 3; c++) at[i * 3 + c] = met.points[k * 3 + c] as number;
				next.push(i);
			}
			on = next;
		}
		for (const [i, number] of first.entries()) {
			if (number < 0) continue;
			let seen = leaves.get(number);
			if (!seen) {
				seen = { crossed: [], covered: [] };
				leaves.set(number, seen);
			}
			seen.crossed.push(crossed[i] as number);
			let through = 0;
			for (let c = 0; c < 3; c++)
				through += ((behind.rgb[i * 3 + c] as number) - (before.rgb[i * 3 + c] as number)) / 3;
			seen.covered.push(1 - Math.min(Math.max(through, 0), 1));
		}
	}

	/** Traces the light to each pixel of a small picture of the view, beside the engine's own. */
	async function drawPicture(
		traced: EngineLightScene,
		plan: LightScenePlan,
		view: Pose,
		engine: LinearPicture,
		colors: LinearPicture,
		glows: LinearPicture,
		{ scale, paths }: { scale: number; paths: number },
		seed: number,
	): Promise<LightPicture> {
		const width = Math.floor(engine.width / scale);
		const height = Math.floor(engine.height / scale);
		const { hits } = pixelHits(view, width, height, plan.solid, plan.reach);
		const mean = (from: LinearPicture, x: number, y: number, c: number) => {
			let sum = 0;
			for (let v = 0; v < scale; v++)
				for (let u = 0; u < scale; u++)
					sum += from.rgb[((y * scale + v) * from.width + x * scale + u) * 3 + c] as number;
			return sum / (scale * scale);
		};
		const drawn = new Float32Array(width * height * 3);
		const reference = new Float32Array(width * height * 3);
		const met: number[] = [];
		for (let i = 0; i < width * height; i++) {
			for (let c = 0; c < 3; c++)
				drawn[i * 3 + c] = mean(engine, i % width, Math.floor(i / width), c);
			if ((hits.distances[i] as number) >= 0) met.push(i);
			// The sky has no surface to light, so the engine's own stands in both pictures.
			else for (let c = 0; c < 3; c++) reference[i * 3 + c] = drawn[i * 3 + c] as number;
		}
		const each = Math.max(1, Math.floor(CHUNK / paths));
		for (let k = 0; k < met.length; k += each) {
			const some = met.slice(k, k + each);
			const places = some.flatMap((i) => [
				...hits.points.subarray(i * 3, i * 3 + 3),
				...hits.normals.subarray(i * 3, i * 3 + 3),
			]);
			for (const [n, light] of traceLight(traced, places, {
				paths,
				seed: seed + k + 1,
			}).entries()) {
				const i = some[n] as number;
				const [x, y] = [i % width, Math.floor(i / width)];
				for (let c = 0; c < 3; c++) {
					const glow = mean(glows, x, y, c);
					const color = Math.max(0, mean(colors, x, y, c) - glow);
					reference[i * 3 + c] = glow + color * (light.total[c] as number);
				}
			}
			page.post('progress', `the tracer draws its picture, ${k + some.length} of ${met.length}`);
			await pass(1);
		}
		return { width, height, engine: drawn, reference };
	}

	page.onMessage((name, data) => {
		if (name === 'frame') answers.shift()?.(data as Parameters<(typeof answers)[number]>[0]);
		if (name !== 'measure') return;
		held = true;
		measure(data as LightRequest).catch((error: unknown) =>
			page.post('failed', error instanceof Error ? (error.stack ?? error.message) : String(error)),
		);
	});
	return {
		...callbacks,
		onUpdate(dt: number) {
			frames++;
			if (!held) callbacks.onUpdate?.(dt);
			for (const wait of waiting.splice(0))
				if (frames >= wait.until) wait.go();
				else waiting.push(wait);
		},
		onLateUpdate(dt: number) {
			if (!held) callbacks.onLateUpdate?.(dt);
		},
	};
}, inner.options);

/** True for a light with no place, whose light the ball shows with the sky's. */
const isEven = (light: Light): boolean =>
	light.lightKind === C.LIGHT_KIND_HEMISPHERE || light.lightKind === C.LIGHT_KIND_AMBIENT;

/** The rotation whose x, y and z axes are a pose's right, its up and the way back from its view. */
function turnOf({ right, up, forward }: Pose): [number, number, number, number] {
	const [xx, xy, xz] = right;
	const [yx, yy, yz] = up;
	const [zx, zy, zz] = [-forward[0], -forward[1], -forward[2]];
	const w = Math.sqrt(Math.max(0, 1 + xx + yy + zz)) / 2;
	const x = Math.sign(yz - zy || 1) * Math.sqrt(Math.max(0, 1 + xx - yy - zz)) * 0.5;
	const y = Math.sign(zx - xz || 1) * Math.sqrt(Math.max(0, 1 - xx + yy - zz)) * 0.5;
	const z = Math.sign(xy - yx || 1) * Math.sqrt(Math.max(0, 1 - xx - yy + zz)) * 0.5;
	const length = Math.hypot(x, y, z, w);
	return [x / length, y / length, z / length, w / length];
}

/** True where a pixel's neighbors show another surface, so its color mixes the two. */
function onEdge(hits: SceneHits, i: number, width: number): boolean {
	for (const by of [-1, 1, -width, width]) {
		if (hits.objects[i + by] !== hits.objects[i] || hits.parts[i + by] !== hits.parts[i])
			return true;
		let same = 0;
		for (let c = 0; c < 3; c++)
			same += (hits.normals[(i + by) * 3 + c] as number) * (hits.normals[i * 3 + c] as number);
		if (same < 0.9) return true;
	}
	return false;
}

/** The mean light of the pixels inside a card's corners. */
function readCard(from: LinearPicture, view: Pose, corners: readonly Rgb[], name: string): Rgb {
	const { width, height, rgb } = from;
	const shape = corners.map((corner) => pixelOf(view, corner, width, height));
	const sum: Rgb = [0, 0, 0];
	let count = 0;
	if (shape.every((pixel) => pixel !== undefined))
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				if (!inside(shape as [number, number][], x + 0.5, y + 0.5)) continue;
				count++;
				for (let c = 0; c < 3; c++)
					sum[c] = (sum[c] as number) + (rgb[(y * width + x) * 3 + c] as number);
			}
	if (count < 6)
		throw new Error(
			`The card ${name} covers ${count} pixels of the view, too few to read. Bring it nearer or draw a larger picture.`,
		);
	return sum.map((v) => v / count) as Rgb;
}

/** True for a point inside a convex shape, whichever way its corners run. */
function inside(shape: readonly [number, number][], x: number, y: number): boolean {
	let sides = 0;
	for (const [k, [ax, ay]] of shape.entries()) {
		const [bx, by] = shape[(k + 1) % shape.length] as [number, number];
		sides += Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
	}
	return Math.abs(sides) === shape.length;
}

/** Joins the traces of one point's chunks into one, each by its share of the paths. */
function joinTraces(
	traces: readonly TracedLight[],
	paths: number,
): Pick<CardLight, 'reference' | 'error' | 'parts' | 'cut'> {
	const parts = new Array<number>(traces[0]?.parts.length ?? 0).fill(0);
	const reference: Rgb = [0, 0, 0];
	let square = 0;
	let cut = 0;
	for (const [k, trace] of traces.entries()) {
		const share = Math.min(CHUNK, paths - k * CHUNK) / paths;
		for (let i = 0; i < parts.length; i++) parts[i]! += trace.parts[i]! * share;
		for (let c = 0; c < 3; c++) reference[c]! += trace.total[c]! * share;
		square += (trace.error * share) ** 2;
		cut += trace.cut;
	}
	return { reference, error: Math.sqrt(square), parts, cut };
}
