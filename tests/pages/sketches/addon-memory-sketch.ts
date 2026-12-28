// Makes the things of one add-on, draws some frames and destroys them, round after round, for the
// add-on memory test. `?addon=` names what a round makes: a lake in the wind, an open sea, waterfalls
// with their spray, or cards of far trees. Each round's meshes are large or many enough that one kept
// from every round would make the engine's mesh memory grow. After each round the sketch notes the
// bytes that the engine holds, and posts them all at the end.
import { type Camera, defineSketch, type SketchContext } from '@null3d/engine';
import { createImpostors } from '@null3d/impostors';
import { createOcean, createWater, createWaterfall, type WaterPoint } from '@null3d/water';
import { createWind, type Wind } from '@null3d/wind';

/** What a round leaves to update in each frame, and to destroy. */
interface Made {
	update?(): void;
	destroy(): void;
}

const ROUNDS = Number(new URL(import.meta.url).searchParams.get('rounds') ?? 12);
/** Frames that each round draws with its things, and after it destroys them. */
const FRAMES = 2;
/** The waterfalls, and the groups of cards, that one round makes. */
const FALLS = 6;
const GROUPS = 400;
/** The lake's radius in meters, and the points along its shore. */
const LAKE = 60;
const SHORE = 48;

const ADDON = new URL(import.meta.url).searchParams.get('addon') ?? '';

/** Makes the things of one round. */
async function make(
	ctx: SketchContext,
	camera: Camera,
	atlas: ReturnType<typeof plainAtlas>,
	wind: Wind | undefined,
): Promise<Made[]> {
	const { scene, materials, geometry, engine } = ctx;
	switch (ADDON) {
		case 'water':
			return [
				createWater(ctx, {
					shapes: {
						kind: 'lake',
						shore: Array.from({ length: SHORE }, (_, k): WaterPoint => {
							const angle = (k / SHORE) * Math.PI * 2;
							return [Math.cos(angle) * LAKE, Math.sin(angle) * LAKE];
						}),
						depth: 4,
						shoreWidth: 10,
					},
					...(wind && { wind: wind.field }),
				}),
			];
		case 'ocean':
			return [createOcean(ctx, { camera, segments: 128 })];
		case 'waterfall':
			return Promise.all(
				Array.from({ length: FALLS }, (_, k) =>
					createWaterfall(ctx, {
						lip: [k * 6 - 15, 0],
						direction: [0, 1],
						halfWidth: 2,
						drop: 14,
					}),
				),
			);
		case 'cards':
			return Array.from({ length: GROUPS }, (_, k) =>
				createImpostors(
					{ scene, materials, geometry, engine },
					{ ...atlas, positions: [(k % 20) - 10, 0, -Math.floor(k / 20)] },
				),
			);
		default:
			throw new Error(`the page got no add-on that this sketch knows: ${ADDON}`);
	}
}

/** The two atlases of a card with one plain view, which every round's cards share. */
function plainAtlas({ textures }: SketchContext) {
	const plain = (value: number) =>
		textures.fromData({
			width: 4,
			height: 4,
			data: new Uint8Array(64).fill(value),
			colorSpace: 'linear',
		});
	return { color: plain(255), surface: plain(128), atlas: { columns: 1, rows: 1 } };
}

export default defineSketch((ctx) => {
	const { scene, geometry, textures, page, quality } = ctx;
	// The governor's steps would set how long the rounds take on a slow machine.
	quality.set({ governor: false });
	const camera = scene.createPerspectiveCamera({
		position: [0, 6, 30],
		target: [0, 0, 0],
		far: 500,
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
	const atlas = plainAtlas(ctx);
	// The lake moves with one wind that stays through every round.
	const wind = ADDON === 'water' ? createWind(ctx, { camera }) : undefined;

	let made: Made[] = [];
	let frameWaiters: (() => void)[] = [];
	const frames = async (count: number) => {
		for (let k = 0; k < count; k++)
			await new Promise<void>((resolve) => frameWaiters.push(resolve));
	};
	const held = { meshes: [] as number[], textures: [] as number[] };
	(async () => {
		for (let round = 0; round < ROUNDS; round++) {
			made = await make(ctx, camera, atlas, wind);
			await frames(FRAMES);
			for (const thing of made) thing.destroy();
			made = [];
			await frames(FRAMES);
			held.meshes.push(geometry.memoryBytes);
			held.textures.push(textures.memoryBytes);
		}
		page.post('done', held);
	})().catch((error: unknown) =>
		page.post('done', { ...held, error: error instanceof Error ? error.message : String(error) }),
	);
	return {
		onUpdate() {
			wind?.update();
			for (const thing of made) thing.update?.();
			const waiting = frameWaiters;
			frameWaiters = [];
			for (const resolve of waiting) resolve();
		},
	};
});
