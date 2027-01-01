// Runs another sketch and measures the light in it: what the engine draws on white, matte cards, and
// what the tracer of tests/lib/light-tracer.ts finds there by following light through every bounce.
// ?demo= names the sketch module from the server's root, with its own query. The page
// tests/pages/light-reference.ts sends the plan in a 'measure' message and answers each 'capture'
// message with the frame's pixels.
//
// The order of the work: the scene runs until the page sends the plan, and then its updates and its
// time stop, so the light and the plants hold still. The engine draws the view with the cards. Then it draws the scene around
// the eye under a plain white light and with every light off, and a white ball under the sky alone.
// From these the tracer knows each surface's color and glow and the sky's light.
import {
	type Camera,
	defineSketch,
	type PerspectiveCamera,
	type Scene,
	type SketchDefinition,
} from '@null3d/engine';
import * as C from '../../../packages/engine/src/generated/core';
import { InstanceBatch, type Light } from '../../../packages/engine/src/scene/scene';
import { makeRandom } from '../../lib/light-reference';
import type { LightScenePlan, LightSpot } from '../../lib/light-reference-scenes';
import {
	coverOf,
	cutsOff,
	fitSky,
	joinExposures,
	type LinearPicture,
	type Patch,
	type Pose,
	pixelDirection,
	poseOf,
	type Rgb,
	readPatch,
	SurfaceStore,
} from '../../lib/light-survey';
import { type TracedLight, traceLight } from '../../lib/light-tracer';
import type { CardLight, LightPicture, LightRequest, LightResult } from '../lib/light-request';
import { EngineLightScene, newHits, ObjectNumbers, readLights } from '../lib/light-scene';
import {
	hideUndrawn,
	kindsOf,
	type LeafCounts,
	meetsAny,
	type PosePictures,
	pixelHits,
	surveyLeaves,
	surveySolids,
} from '../lib/light-surfaces';
import { stillClock } from '../lib/still-clock';
import { withMembers } from '../lib/with-members';

const path = new URL(import.meta.url).searchParams.get('demo');
if (!path?.startsWith('/'))
	throw new Error('Add ?demo= with the path of a sketch module from the server root.');
/** The engine makes its clock before it runs this sketch, and its class is the same. */
const holdTime = stillClock();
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
/** How thick a card is, in meters. */
const CARD_DEPTH = 0.01;
/** The share of a card's side that a reading takes, so its edges stay out. */
const READ_SHARE = 0.5;
/** The frames that settle after a change of the lights, and before the engine's light is read. */
const FRAMES = { change: 3, light: 12 } as const;
/**
 * The exposures of a joined picture's captures, from the brightest. The light of a scene starts four
 * stops higher than the colors do, since the light of a night is a few thousandths of white.
 */
const COLOR_EXPOSURES = [4, 1 / 4, 1 / 64] as const;
const LIGHT_EXPOSURES = [64, ...COLOR_EXPOSURES] as const;
/** What the tracer's leaf holes add to the seed, so that they follow no card's own paths. */
const HOLES_SEED = 0x5eed;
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
	// No getter of a batch gives the draw range that all its rows share, or the bounding radius that
	// it was given, so this notes each call.
	const ranges = new Map<InstanceBatch, readonly [number, number]>();
	const setRange = InstanceBatch.prototype.setDrawRange;
	InstanceBatch.prototype.setDrawRange = function (start: number, end: number) {
		ranges.set(this, [start, end]);
		setRange.call(this, start, end);
	};
	const radii = new Map<InstanceBatch, number>();
	const setRadius = InstanceBatch.prototype.setBoundingRadius;
	InstanceBatch.prototype.setBoundingRadius = function (radius: number) {
		setRadius.call(this, radius);
		radii.set(this, radius);
	};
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
	/** The size of the first frame that the page captures, which every later frame must match. */
	let frameSize: { width: number; height: number } | undefined;

	/**
	 * The frame's linear light, from captures at falling exposures. It stops at the first capture
	 * that cut no pixel off, since a darker one has nothing to add.
	 */
	const shoot = async (
		settle: number,
		shaded: boolean,
		exposures: readonly number[] = COLOR_EXPOSURES,
	): Promise<LinearPicture> => {
		const captures: { exposure: number; pixels: Uint8Array }[] = [];
		let size = { width: 0, height: 0 };
		for (const [k, exposure] of exposures.entries()) {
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
			if (!frameSize) frameSize = { width: frame.width, height: frame.height };
			else if (frame.width !== frameSize.width || frame.height !== frameSize.height)
				throw new Error(
					`The engine changed the picture size from ${frameSize.width} x ${frameSize.height} to ${frame.width} x ${frame.height}, so the pictures do not match.`,
				);
			if (!cutsOff(frame.pixels)) break;
		}
		return joinExposures(captures, size.width, size.height);
	};

	const measure = async ({ plan, spot, paths, picture, seed }: LightRequest) => {
		const eye = camera;
		if (!eye) throw new Error('the sketch set no active camera');
		const view = poseOf(spot.eye, spot.target, spot.fov);
		// The survey divides one picture by another, so every picture shows the same moment.
		holdTime();
		await pass(FRAMES.change);
		const moment = context.time.now;
		const ownLayers = eye.getLayers();
		const drawn = ownLayers & ~plan.air;
		const look = (pose: Pose, fov: number, layers: number) => {
			const { eye: at, forward } = pose;
			eye.setFov(fov);
			eye.setPosition(at[0], at[1], at[2]);
			eye.lookAt(at[0] + forward[0], at[1] + forward[1], at[2] + forward[2]);
			eye.setLayers(layers);
		};
		// A tree stands as a mesh and as a far card at one place, and only one of them draws. The
		// other is out of the rays' way while the cards find their places and from the survey on. The
		// engine's own light comes from the scene as it is.
		look(view, spot.fov, drawn);
		const placing = hideUndrawn(scene, view.eye, ranges, radii);
		await pass(FRAMES.change);
		const cards = standCards(plan, spot, view);
		placing.show();

		// The engine's own light, with the screen's bounce light and without it.
		look(view, spot.fov, drawn | CARD_LAYER);
		page.post('progress', 'the engine draws its light');
		const engine = await shoot(FRAMES.light, true, LIGHT_EXPOSURES);
		const rays = quality.settings.bounceRays;
		let still: LinearPicture | undefined;
		if (rays > 0) {
			quality.set({ bounceRays: 0 });
			still = await shoot(FRAMES.light, true, LIGHT_EXPOSURES);
			quality.set({ bounceRays: rays });
		}
		const cardLight = cards.map(({ patch, name }) => {
			const read = (from: LinearPicture) => readPatch(from, view, patch, name);
			return { engine: read(engine), withoutScreen: still && read(still) };
		});
		// A light reaches only a view that shares a layer with it.
		const burning = ([...scene.litLights] as Light[]).filter(
			(light) => (light.getLayers() & ownLayers) !== 0,
		);
		const lights = readLights(burning);

		const hidden = hideUndrawn(scene, view.eye, ranges, radii).count;
		// The sky's light alone, on a white ball far above everything.
		page.post('progress', 'the engine draws the sky on a ball');
		quality.set({ bounceRays: 0 });
		const smoothing = quality.settings.antialias;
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
		const random = makeRandom(seed + HOLES_SEED);
		const traced = new EngineLightScene(scene, plan, numbers, store, { ...lights, sky }, random);
		const survey = { scene, plan, traced, numbers, store };
		const leaves: LeafCounts = new Map();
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
		for (const { patch, name } of cards) {
			const share = Math.min(...readPatch(seen, view, patch, name));
			if (share < CARD_SEEN)
				throw new Error(
					`Something stands before the card ${name}: the eye sees ${(100 * share).toFixed(0)}% of it. Move the card or the eye.`,
				);
		}
		let colors: LinearPicture | undefined;
		let glows: LinearPicture | undefined;
		for (const [k, pose] of poses.entries()) {
			page.post('progress', `the engine draws the colors, ${k + 1} of ${poses.length}`);
			const shootAll = async (layers: number): Promise<PosePictures> => {
				look(pose, k === 0 ? spot.fov : 90, layers);
				light(1, 0);
				const lit = await shoot(FRAMES.change, false);
				light(0, 1);
				const around = await shoot(FRAMES.change, false);
				light(0, 0);
				return { lit, around, glow: await shoot(FRAMES.change, false) };
			};
			const earlier = poses.slice(0, k);
			const pictures = await shootAll(drawn);
			if (k === 0) [colors, glows] = [pictures.lit, pictures.glow];
			const { width, height } = pictures.lit;
			// Most views of a street or a court hold no plants, and then four pictures fewer do.
			if (
				plan.leaves === 0 ||
				!meetsAny(pixelHits(scene, pose, width, height, plan.leaves, plan.reach).hits)
			) {
				surveySolids(survey, pose, earlier, pictures);
				continue;
			}
			// The leaves alone, before black and before white: what the white adds comes through holes.
			const alone = await shootAll(plan.leaves);
			scene.setBackground('#ffffff');
			const leafPictures = { ...alone, white: await shoot(FRAMES.change, false) };
			scene.setBackground('#000000');
			surveySolids(survey, pose, earlier, pictures, leafPictures);
			surveyLeaves(survey, pose, earlier, leafPictures, leaves);
		}
		const everyCrossed: number[] = [];
		const everyCovered: number[] = [];
		for (const [number, { crossed, covered }] of leaves) {
			// A kind that stands before or behind another in every pixel takes the cover of them all.
			if (crossed.length === 0) continue;
			traced.covers.set(number, coverOf(crossed, covered));
			// A scene's leaf pixels can number in the hundreds of thousands, more than one call's
			// arguments hold.
			for (const value of crossed) everyCrossed.push(value);
			for (const value of covered) everyCovered.push(value);
		}
		if (everyCrossed.length > 0) traced.cover = coverOf(everyCrossed, everyCovered);
		const leafArea = [...leaves.values()].reduce((sum, { area }) => sum + area, 0);
		const leafColor = [0, 1, 2].map(
			(c) =>
				[...leaves.values()].reduce((sum, { color }) => sum + (color[c] as number), 0) / leafArea,
		) as Rgb;

		if (context.time.now !== moment)
			throw new Error(
				'The time went on during the survey, so a moving leaf stands elsewhere in each picture.',
			);
		if (quality.settings.antialias !== smoothing)
			throw new Error(
				`The engine changed its edge smoothing from ${smoothing} to ${quality.settings.antialias} during the survey, so the pictures do not match.`,
			);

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
			const { middle, normal, across, up } = card.patch;
			const parts: TracedLight[] = [];
			for (let done = 0; done < paths; done += CHUNK) {
				const some = Math.min(CHUNK, paths - done);
				parts.push(
					...traceLight(traced, [...middle, ...normal], {
						paths: some,
						patches: [...across, ...up],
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
			hidden,
			...(leaves.size > 0 && { leafCover: traced.cover, leafKinds: kindsOf(leaves) }),
			...(leafArea > 0 && { leafColor }),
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
		const mesh = geometry.box({ width: plan.card, height: plan.card, depth: CARD_DEPTH });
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
			const [across, up] = [pose.right, pose.up].map((axis) => axis.map((v) => v * half)) as [
				Rgb,
				Rgb,
			];
			// The front of the card, which the engine lights and the eye sees.
			const middle = point.map((v, c) => v + (CARD_DEPTH / 2) * (normal[c] as number)) as Rgb;
			const patch: Patch = { middle, normal, across, up };
			return { name, patch, point, normal };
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
			const picture = await shoot(k === 0 ? FRAMES.light : FRAMES.change, false, LIGHT_EXPOSURES);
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
		const { hits } = pixelHits(scene, view, width, height, plan.solid, plan.reach);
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

/** Joins the traces of one point's chunks into one, each by its share of the paths. */
function joinTraces(
	traces: readonly TracedLight[],
	paths: number,
): Pick<CardLight, 'reference' | 'error' | 'guessed' | 'parts' | 'cut'> {
	const parts = new Array<number>(traces[0]?.parts.length ?? 0).fill(0);
	const reference: Rgb = [0, 0, 0];
	let square = 0;
	let guessed = 0;
	let cut = 0;
	for (const [k, trace] of traces.entries()) {
		const share = Math.min(CHUNK, paths - k * CHUNK) / paths;
		for (let i = 0; i < parts.length; i++) parts[i]! += trace.parts[i]! * share;
		for (let c = 0; c < 3; c++) reference[c]! += trace.total[c]! * share;
		square += (trace.error * share) ** 2;
		guessed += trace.guessed * share;
		cut += trace.cut;
	}
	return { reference, error: Math.sqrt(square), guessed, parts, cut };
}
