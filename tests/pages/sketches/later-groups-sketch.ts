// A scene whose second part streams in after the first frame, in a later residency group, for the
// test of the documented pattern in a production build. The first view stands in the setup: a lit
// floor and a box under a sun that casts shadows. The later group holds a downloaded model, whose
// file gives some of its meshes instancing of their own, a sphere with a clear coat, whose shaders
// load on first use, mapped with a checker made in code that takes many frames to upload, and a
// batch of boxes made in code, which hides by its active row count rather than with `setVisible`.
// The start data's `mode` says how the later group comes in:
// - 'whole': the setup builds both parts in the first view's group, so the first frame waits for
//   every texture. Its picture is the reference of the others.
// - 'streamed': the documented pattern. When the page asks, the sketch loads the group, makes its
//   objects hidden, waits for `scene.warmUp()` and `engine.resident('later')`, and tells the page.
//   It shows them when the page asks.
// - 'no-warm-up': the sketch waits for the group's textures alone, and makes the objects only when
//   the page asks, so they show before any frame built their pipelines.
// - 'no-wait': the sketch makes the objects hidden and waits for the warm-up alone, so they show
//   before the group's textures are all on the GPU.
// The sketch posts `ready` once its wait has ended, and `revealed` once it has shown the group, each
// with the frame and the textures that still wait to upload.
import { defineSketch, type Prefab, type SketchContext, type Texture } from '@null3d/engine';

const MODEL = new URL('../assets/models/asset-scene.glb', import.meta.url);

/** How the later group comes in, as the file's header describes. */
export type LaterMode = 'whole' | 'streamed' | 'no-warm-up' | 'no-wait';

/** The page's start data. */
export interface LaterData {
	mode: LaterMode;
}

/** The later group's name. */
const LATER = 'later';
/** The checker's texels on each side: 4 MiB of texels, so a software GPU still has it to upload. */
const CHECKER = 1024;
/** The checker's squares on each side. */
const SQUARES = 8;

/** A checker of two colors, made in code, so its upload takes the frames that its size asks. */
function checker(): Uint8Array {
	const data = new Uint8Array(CHECKER * CHECKER * 4);
	const square = CHECKER / SQUARES;
	for (let y = 0; y < CHECKER; y++)
		for (let x = 0; x < CHECKER; x++) {
			const odd = (Math.floor(x / square) + Math.floor(y / square)) % 2 === 1;
			const at = 4 * (y * CHECKER + x);
			data[at] = odd ? 240 : 30;
			data[at + 1] = odd ? 200 : 60;
			data[at + 2] = odd ? 40 : 160;
			data[at + 3] = 255;
		}
	return data;
}

/** The later group's parts: the model, and the checker for the sphere. */
interface LaterParts {
	model: Prefab;
	map: Texture;
}

/** Downloads and makes the later group's parts, in `group`. */
async function loadParts({ assets, textures }: SketchContext, group: string): Promise<LaterParts> {
	const map = textures.fromData({ width: CHECKER, height: CHECKER, data: checker(), group });
	const model = await assets.loadGltf(MODEL.href, { group });
	return { model, map };
}

/** The code-made batch's rows: boxes in a row along the front, so its draws show in the picture. */
const ROWS = 6;

/** Places the later group's objects, shown or hidden, and gives the function that shows them. */
function place(
	{ scene, geometry, materials }: SketchContext,
	{ model, map }: LaterParts,
	visible: boolean,
): () => void {
	const copy = scene.instantiate(model, {
		position: [1.2, 0, 0],
		scale: [0.6, 0.6, 0.6],
		castShadows: true,
		receiveShadows: true,
	});
	const sphere = scene.createMesh({
		mesh: geometry.sphere({ radius: 0.7 }),
		material: materials.standard({ map, roughness: 0.6, clearcoat: 1, clearcoatRoughness: 0.1 }),
		position: [-1.6, 0.7, 0.6],
		castShadows: true,
	});
	// A batch made in code: it is no object, so it hides by its active row count rather than with
	// `setVisible`. Six boxes stand along the front of the floor.
	const batch = scene.createInstances(geometry.box({ width: 0.2, height: 0.2, depth: 0.2 }), ROWS, {
		material: materials.standard({ color: '#3f8f5a', roughness: 0.45 }),
		castShadows: true,
		receiveShadows: true,
	});
	for (let row = 0; row < ROWS; row++) batch.positions.set([-2.4 + row * 0.42, 0.1, 2.2], row * 3);
	batch.markDirty();
	const show = (shown: boolean) => {
		copy.setVisible(shown);
		sphere.setVisible(shown);
		batch.setActiveCount(shown ? ROWS : 0);
	};
	show(visible);
	return () => show(true);
}

export default defineSketch<LaterData>(async (context) => {
	const { scene, geometry, materials, quality, post, page, data, time, textures, engine } = context;
	// The smallest upload budget, so the checker takes many frames to reach the GPU.
	quality.set({ uploadBytesPerFrame: 64 * 1024, minRenderScale: 1, maxRenderScale: 1 });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#60666e');
	// The sun casts shadows. The automatic shadow fit follows the visible receivers, and the group
	// lies nearer than the scene's farthest receiver, so showing it moves neither the fit nor the
	// shadow pass. The whole start, the streamed start and the reference share this scene.
	scene.createDirectionalLight({
		direction: [-1, -2, -1],
		color: '#ffffff',
		intensity: 3,
		castShadows: true,
	});
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.4 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 0.5,
			far: 30,
			position: [4.5, 4.5, 7],
			target: [0, 0.7, 0],
		}),
	);
	scene
		.createMesh({
			mesh: geometry.plane({ width: 8, height: 8 }),
			material: materials.standard({ color: '#9aa39b', roughness: 0.9 }),
			receiveShadows: true,
		})
		.setRotationEuler(-Math.PI / 2, 0, 0);
	scene.createMesh({
		mesh: geometry.box({ width: 0.8, height: 0.8, depth: 0.8 }),
		material: materials.standard({ color: '#b5523b', roughness: 0.5 }),
		position: [0, 0.4, -1.8],
		castShadows: true,
		receiveShadows: true,
	});
	const { mode } = data as LaterData;
	if (mode === 'whole') {
		place(context, await loadParts(context, 'first-view'), true);
		return {
			onUpdate() {
				if (time.frame % 4 === 0)
					page.post('textures', { frame: time.frame, pending: textures.pendingUploads });
			},
		};
	}
	/** Tells the page a step, with the frame and the uploads that still wait. */
	const report = (name: string) =>
		page.post(name, { frame: time.frame, waiting: textures.pendingUploads });
	let reveal = () => {};
	const stream = async () => {
		const parts = await loadParts(context, LATER);
		if (mode === 'no-warm-up') {
			await engine.resident(LATER);
			reveal = () => {
				place(context, parts, true);
			};
		} else {
			reveal = place(context, parts, false);
			if (mode === 'no-wait') await scene.warmUp();
			else await Promise.all([scene.warmUp(), engine.resident(LATER)]);
		}
		report('ready');
	};
	// Probe: after the reveal, follow the group's texture uploads until they rest, and report when
	// the group's full chain is resident.
	let watchTextures = false;
	let texturesStill = 0;
	let texturesRested = false;
	page.onMessage((type) => {
		if (type === 'stream')
			stream().catch((error) =>
				page.post('failed', String(error instanceof Error ? error.message : error)),
			);
		if (type === 'reveal') {
			reveal();
			report('revealed');
			watchTextures = true;
			void engine
				.resident(LATER, { full: true })
				.then(() => page.post('textures-full', { frame: time.frame }));
		}
	});
	return {
		onUpdate() {
			if (!watchTextures) return;
			const pending = textures.pendingUploads;
			if (time.frame % 4 === 0 || pending === 0)
				page.post('textures', { frame: time.frame, pending });
			texturesStill = pending === 0 ? texturesStill + 1 : 0;
			if (!texturesRested && texturesStill >= 2) {
				texturesRested = true;
				page.post('textures-rested', { frame: time.frame, pending });
			}
		},
	};
});
