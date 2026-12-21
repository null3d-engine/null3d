// A game whose player leaves while the engine plans the levels of large meshes. It packs its save in a
// task, which the same worker runs. The host test (tests/native/host.cpp) builds this with the engine's
// own page, loader, worker and planner, and closes the host while a plan runs.
import '../../../packages/engine/src/host/page';
import { planLevels } from '../../../packages/engine/src/scene/mesh-levels';
import { runTask } from '../../../packages/engine/src/shared/run-task';
import { bumpyGrid, planningWords } from '../../lib/level-meshes';

const game = globalThis as typeof globalThis & {
	/** How many plans have given their levels. */
	plansAnswered: number;
	/** The error of a plan that failed. */
	planError?: string;
	/** The packed save, once it is complete. */
	save?: string;
	/** Plans the levels of `count` meshes of `size` cells a side. */
	plan(count: number, size: number): void;
};
const pack = { name: 'pack', script: new URL('./pack.ts', import.meta.url) };

game.plansAnswered = 0;
game.plan = (count, size) => {
	const arrays = bumpyGrid(size);
	for (let i = 0; i < count; i++)
		planLevels(
			{
				words: planningWords(arrays),
				cards: false,
				maxLevels: 7,
				skipFlat: false,
				parts: 1,
				basePieces: true,
				copies: 1,
			},
			'mesh.buildLevels',
			(code, message) => new Error(`${code}: ${message}`),
		).then(
			() => void game.plansAnswered++,
			(error) => (game.planError = String(error)),
		);
};
addEventListener('pagehide', async () => {
	const numbers = Uint32Array.from({ length: 100_000 }, (_, i) => i);
	game.save = await runTask<string>(pack, numbers);
});

export default {};
