import { describe, expect, it } from 'bun:test';
import { EngineError } from '../errors/engine-error';
import {
	FirstFrame,
	ResidentGroups,
	SceneBuilt,
	SceneSettled,
	TexturesResident,
} from './first-frame';

describe('FirstFrame', () => {
	it('resolves once the GPU has finished the first frame, and a later stop changes nothing', async () => {
		const first = new FirstFrame();
		first.drawn();
		first.stopped(false, new EngineError('E1404', 'the render worker failed.'));
		await expect(first.promise).resolves.toBeUndefined();
	});

	it('rejects with the failure that ended the frames before the first one', async () => {
		const first = new FirstFrame();
		const failure = new EngineError('E1404', 'the render worker failed: Unable to create texture.');
		first.stopped(false, failure);
		first.drawn();
		await expect(first.promise).rejects.toBe(failure);
	});

	it('rejects with E1420 when the page stops the engine before its first frame', async () => {
		const first = new FirstFrame();
		first.stopped(false);
		const error = await first.promise.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EngineError);
		expect((error as EngineError).code).toBe('E1420');
	});

	it('resolves at a stop once the GPU has finished the first frame, before the page saw it', async () => {
		const first = new FirstFrame();
		first.stopped(true);
		await expect(first.promise).resolves.toBeUndefined();
	});

	it('leaves no unhandled rejection when nothing waits for the first frame', async () => {
		const unhandled: unknown[] = [];
		const listen = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', listen);
		try {
			new FirstFrame().stopped(false);
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', listen);
		}
	});
});

describe('TexturesResident', () => {
	it('rejects with the stall error, and a later reached changes nothing', async () => {
		const resident = new TexturesResident();
		const failure = new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.');
		resident.stalled(failure);
		resident.reached();
		await expect(resident.promise).rejects.toBe(failure);
	});

	it('keeps its resolution when the textures reached the GPU before a later stall', async () => {
		const resident = new TexturesResident();
		resident.reached();
		resident.stalled(
			new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.'),
		);
		await expect(resident.promise).resolves.toBeUndefined();
	});

	it('does not reject while the textures are still uploading', async () => {
		const resident = new TexturesResident();
		await Promise.race([
			new Promise((resolve) => setTimeout(resolve, 10)),
			resident.promise.then(() => expect.unreachable()),
		]);
		resident.reached();
		await expect(resident.promise).resolves.toBeUndefined();
	});
});

describe('SceneBuilt', () => {
	it('resolves once the scene is built, and a later stall or stop changes nothing', async () => {
		const built = new SceneBuilt();
		built.reached();
		built.stalled(new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.'));
		built.stopped(new EngineError('E1404', 'the render worker failed.'));
		await expect(built.promise).resolves.toBeUndefined();
	});

	it('rejects with the stall error, and a later report that the scene was built changes nothing', async () => {
		const built = new SceneBuilt();
		const failure = new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.');
		built.stalled(failure);
		built.reached();
		await expect(built.promise).rejects.toBe(failure);
	});

	it('rejects with the failure that ended the frames, or with E1420 for a stop that none caused', async () => {
		const failed = new SceneBuilt();
		const failure = new EngineError('E1404', 'the render worker failed.');
		failed.stopped(failure);
		await expect(failed.promise).rejects.toBe(failure);
		const ended = new SceneBuilt();
		ended.stopped();
		const error = await ended.promise.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EngineError);
		expect((error as EngineError).code).toBe('E1420');
		expect((error as EngineError).message).toContain('before its scene was built');
	});
});

describe('SceneSettled', () => {
	it('resolves once the scene settled, and a later stall or stop changes nothing', async () => {
		const settled = new SceneSettled();
		settled.reached();
		settled.stalled(new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.'));
		settled.stopped(new EngineError('E1404', 'the render worker failed.'));
		await expect(settled.promise).resolves.toBeUndefined();
	});

	it('rejects with the stall error, and a later report that the scene settled changes nothing', async () => {
		const settled = new SceneSettled();
		const failure = new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.');
		settled.stalled(failure);
		settled.reached();
		await expect(settled.promise).rejects.toBe(failure);
	});

	it('rejects with the failure that ended the frames, or with E1420 for a stop that none caused', async () => {
		const failed = new SceneSettled();
		const failure = new EngineError('E1404', 'the render worker failed.');
		failed.stopped(failure);
		await expect(failed.promise).rejects.toBe(failure);
		const ended = new SceneSettled();
		ended.stopped();
		const error = await ended.promise.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EngineError);
		expect((error as EngineError).code).toBe('E1420');
	});
});

describe('ResidentGroups', () => {
	it('resolves each group once the sketch thread reports it, before or after the page asks', async () => {
		const groups = new ResidentGroups();
		const detail = groups.of('detail').promise;
		groups.reached('first-view');
		groups.reached('detail');
		await expect(detail).resolves.toBeUndefined();
		await expect(groups.of('first-view').promise).resolves.toBeUndefined();
	});

	it('tells the sketch thread of each group that the page waits for before the thread reports it', () => {
		const told: string[] = [];
		const groups = new ResidentGroups((group) => told.push(group));
		void groups.of('detail');
		void groups.of('detail');
		groups.reached('first-view');
		void groups.of('first-view');
		void groups.of('far');
		expect(told).toEqual(['detail', 'far']);
	});

	it('fails every waiting group at a stop, and a group asked for after it at once', async () => {
		const groups = new ResidentGroups();
		const waiting = groups.of('detail').promise;
		const failure = new EngineError('E1404', 'the render worker failed.');
		groups.stopped(failure);
		await expect(waiting).rejects.toBe(failure);
		await expect(groups.of('after').promise).rejects.toBe(failure);
	});
});
