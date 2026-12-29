import { expect, it } from 'bun:test';
import { MEMORY_COST_GEOMETRY_ROOM } from '../generated/core';
import type { CoreGlue } from '../shared/core';
import { stageWanted } from './gltf';
import type { CoreMemory } from './memory';
import type { MeshGeometry } from './resources';

/** A mesh whose level on screen is the one that a pending stage replaces, over `room()` bytes. */
function onScreen(room: () => number) {
	const asked: number[] = [];
	const glue = {
		memoryCost: (figure: number) => {
			asked.push(figure);
			return room();
		},
		watchStageLevels: () => 0,
		unwatchStageLevels: () => 0,
		stageLevelPicks: () => 1,
		stageBandPicks: () => 0,
		stageFrames: () => 1,
	} as unknown as CoreGlue;
	const core = { glue } as unknown as CoreMemory;
	const prefab = { live: true };
	const mesh = { live: true, id: 1 } as unknown as MeshGeometry;
	return {
		asked,
		prefab,
		wanted: (bytes: number) => stageWanted({ core }, prefab, [mesh], null, bytes),
	};
}

it('starts a stage on screen while the geometry memory limit has room for it, or none is set', async () => {
	const some = onScreen(() => 1000);
	expect(await some.wanted(999)).toBe(true);
	expect(some.asked).toEqual([MEMORY_COST_GEOMETRY_ROOM]);
	expect(await onScreen(() => Number.POSITIVE_INFINITY).wanted(1e12)).toBe(true);
});

it('holds a stage back while meshes have no room, and starts it once they do', async () => {
	let room = 0;
	const { wanted } = onScreen(() => room);
	let answer: boolean | undefined;
	const waiting = wanted(500).then((value) => {
		answer = value;
	});
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(answer).toBeUndefined();
	room = 501;
	await waiting;
	expect(answer).toBe(true);
});

it('gives a stage up once its model has gone, whatever the room', async () => {
	const { prefab, wanted } = onScreen(() => 0);
	const waiting = wanted(500);
	prefab.live = false;
	expect(await waiting).toBe(false);
});
