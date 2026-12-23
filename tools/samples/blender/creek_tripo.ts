// Builds the Creek garden's models that start as Tripo3D meshes: creek_tripo.py's statue on its
// slab, the stone lantern, the roofed gate, its roof dragon and three boulders, optimized and
// packed one file each, as `build.ts` says. The scene draws the boulders with its own rock, so
// `bare_rock.py` then takes their pictures out. The raw downloads come from the pinned sample
// content, as the sample-assets repository keeps them in `sources/showcase/creek-raw/`;
// `--raw <folder>` names another folder.
//
//   bun tools/samples/blender/creek_tripo.ts <output folder> [--raw <folder>] [--preview <folder>]
//     [--models <a,b>]
import { renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { samplePath } from '../../lib/samples';
import { buildScene, chosenModels } from './build';

const BOULDERS = ['boulder-1', 'boulder-2', 'boulder-3'];
const MODELS = ['statue', 'lantern', 'gate', 'dragon', ...BOULDERS];

await buildScene({
	script: 'creek_tripo.py',
	models: MODELS,
	// Stone and bronze hide what lies behind them; the asset tool leaves out any model that
	// encloses too little to block.
	blockers: MODELS,
	swaying: [],
	options: { '--raw': dirname(dirname(samplePath('sources/showcase/creek-raw/statue/model.glb'))) },
});

const out = resolve(process.argv[2] as string);
for (const model of chosenModels(MODELS).filter((name) => BOULDERS.includes(name))) {
	const file = join(out, `${model}.glb`);
	const bare = `${file}.bare`;
	const run = Bun.spawnSync(['python3', '-I', join(import.meta.dir, 'bare_rock.py'), file, bare], {
		stderr: 'pipe',
	});
	if (run.exitCode !== 0) throw new Error(`${model}.glb kept its pictures:\n${run.stderr}`);
	renameSync(bare, file);
}
