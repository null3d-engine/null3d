// Shared textures: one painted pot at three levels of detail, each level a GLB file of its own that
// names one PNG picture file. The asset tool's levels name KTX2 files, which share the same way.
// assets.loadGltf loads the three files,
// and the engine makes one texture for the picture, which the three models hold together: three
// levels cost the texture memory of one. The Textures button gives each level its own address for
// the same picture, so each model makes its own texture, and the figures triple. The labels give
// each level's triangles, the textures that the models hold, and the engine's texture memory, the
// figure that engine.measure() reports as residentBytes. That figure keeps the room of textures
// that a switch freed, for the next textures of their size, and the label says how much of it is
// free. files.ts makes the files in code, and studio.ts the scenery.
import { defineSketch, type Object3D, type Prefab } from '@null3d/engine';
import { createObjectUrl, revokeObjectUrl } from '@null3d/engine/host/services/blob';
import { interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { HEIGHT, type Level, levelFile, picture, triangles } from './files';
import { studio } from './studio';

/** The three levels, finest first: segments around the pot and rows up it. */
const LEVELS: readonly Level[] = [
	{ segments: 96, rows: 48 },
	{ segments: 32, rows: 16 },
	{ segments: 12, rows: 6 },
];
/** The gap between the pots, and the height of their plinths' tops, in meters. */
const SPACING = 1.7;
const TOP = 0.3;
const MIB = 1024 * 1024;

/** The bytes in MiB, to one decimal place. */
const mib = (bytes: number) => `${(bytes / MIB).toFixed(1)} MiB`;

export default defineSketch<{ textures?: string }>(async (ctx) => {
	const { scene, assets, debug, ui, page, time } = ctx;
	reportLoading(ctx);
	const places = LEVELS.map((_, k) => (k - 1) * SPACING);
	const plinths = studio(ctx, places, TOP);
	const middle = plinths[1] as Object3D;
	ui.trackLabel(middle, 'held', { offset: [0, -TOP / 2, 1.1] });
	ui.trackLabel(middle, 'engine', { offset: [0, -TOP / 2, 1.6] });

	const png = await picture();
	let shown: { prefabs: Prefab[]; copies: Object3D[]; urls: string[] } | undefined;
	const posted = new Map<string, string>();
	const label = (id: string, text: string) => {
		if (posted.get(id) !== text) page.post('label', { id, text });
		posted.set(id, text);
	};
	/** The labels under the pots: the textures that the models hold, and the engine's figure. */
	const memory = () => {
		const held = new Set(shown?.prefabs.flatMap((prefab) => prefab.textures));
		const bytes = [...held].reduce((sum, texture) => sum + texture.bytes, 0);
		label(
			'held',
			`${held.size === 1 ? 'One texture' : `${held.size} textures`} for 3 pots: ${mib(bytes)}`,
		);
		const engine = debug.frameStats().textureBytes;
		const free = engine - bytes;
		label(
			'engine',
			engine === 0
				? 'Texture memory: …'
				: `Texture memory: ${mib(engine)}${free >= MIB / 10 ? `, ${mib(free)} of it free for new textures` : ''}`,
		);
	};
	// Each switch loads the three files anew, then destroys the models of the last switch.
	let queue = Promise.resolve();
	const show = (share: boolean) =>
		(queue = queue.then(async () => {
			const one = createObjectUrl(png);
			const images = LEVELS.map((_, k) => (share || k === 0 ? one : createObjectUrl(png)));
			const files = LEVELS.map((level, k) =>
				createObjectUrl(levelFile(level, images[k] as string)),
			);
			const prefabs = await Promise.all(files.map((file) => assets.loadGltf(file)));
			if (shown) {
				for (const copy of shown.copies) copy.destroy();
				for (const prefab of shown.prefabs) prefab.destroy();
				for (const url of shown.urls) revokeObjectUrl(url);
			}
			const copies = prefabs.map((prefab, k) => {
				const copy = scene.instantiate(prefab, {
					position: [places[k] as number, TOP, 0],
					dynamic: true,
					castShadows: true,
					receiveShadows: true,
				});
				ui.trackLabel(copy, `level-${k}`, { offset: [0, HEIGHT + 0.2, 0] });
				const level = LEVELS[k] as Level;
				page.post('label', {
					id: `level-${k}`,
					text: `Level ${k}: ${triangles(level).toLocaleString('en')} triangles`,
				});
				return copy;
			});
			shown = { prefabs, copies, urls: [...new Set(images), ...files] };
			memory();
		}));
	page.onMessage((name, value) => {
		if (name === 'textures') void show(value !== 'One per pot');
	});
	// The page's address can name the choice to start with, which the page passes as start data.
	await show(ctx.data?.textures !== 'One per pot');

	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.05,
		far: 100,
		position: [0.6, 2.4, 6.2],
		target: [0, 1, 0],
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: [0, 1, 0], minDistance: 2, maxDistance: 14 });
	let since = 0;
	return {
		onUpdate(dt) {
			for (const copy of shown?.copies ?? []) copy.setRotationEuler(0, time.now * 0.3, 0);
			view.update(dt);
			// The engine's figure follows the uploads, so the label reads it again twice a second.
			since += dt;
			if (since >= 0.5) {
				since = 0;
				memory();
			}
		},
	};
});
