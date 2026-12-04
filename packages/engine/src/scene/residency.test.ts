import { describe, expect, test } from 'bun:test';
import { TEXTURE_RESIDENCY_GROUPS } from '../generated/core';
import { checkResidentOptions } from '../shared/texture-progress';
import { type GroupedTexture, ResidencyGroups } from './residency';

interface Report {
	phase: 'decode' | 'upload';
	done: number;
	total: number;
	group: string;
}

/** Waits past the reporter's interval, so every queued figure has sent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

/** A scene's groups whose reports and group moves the test reads. */
function groupsOf() {
	const reports: Report[] = [];
	const moves: string[] = [];
	const groups = new ResidencyGroups((phase, done, total, _figures, group) =>
		reports.push({ phase, done, total, group }),
	);
	groups.textures = {
		setGroup: (texture, id) => moves.push(`set ${texture.handle} ${id}`),
		joinGroup: (texture, id) => moves.push(`join ${texture.handle} ${id}`),
	};
	return { groups, reports, moves };
}

/** A texture whose upload the test sets. */
function fakeTexture(handle: number): GroupedTexture & { uploaded: boolean; live: boolean } {
	return { handle, uploaded: false, live: true, decodedBytes: 16 };
}

/** The last report of a phase for one group. */
function lastOf(reports: readonly Report[], phase: Report['phase'], group: string) {
	return reports.filter((report) => report.phase === phase && report.group === group).at(-1);
}

describe('residency groups', () => {
	test('gives the first view id 0 and each new name the next id, and refuses a bad name', () => {
		const { groups } = groupsOf();
		expect(groups.id(undefined, 'assets.loadTexture')).toBe(0);
		expect(groups.id('first-view', 'assets.loadTexture')).toBe(0);
		expect(groups.id('detail', 'assets.loadTexture')).toBe(1);
		expect(groups.id('far', 'assets.loadTexture')).toBe(2);
		expect(groups.id('detail', 'assets.loadTexture')).toBe(1);
		expect(groups.named).toBe(0b111);
		expect(() => groups.id('', 'assets.loadTexture')).toThrow('E1226');
		expect(() => groups.id(3, 'assets.loadTexture')).toThrow('E1226');
		const heard: string[] = [];
		groups.onNamed = (name, id) => heard.push(`${name} ${id}`);
		expect(groups.known('waited')).toBeUndefined();
		expect(groups.id('waited', 'assets.loadTexture')).toBe(3);
		expect(groups.id('waited', 'assets.loadTexture')).toBe(3);
		expect(heard).toEqual(['waited 3']);
		expect(groups.named).toBe(0b1111);
		for (let k = groups.named.toString(2).length; k < TEXTURE_RESIDENCY_GROUPS; k++)
			groups.id(`group ${k}`, 'assets.loadTexture');
		expect(groups.named).toBe(2 ** TEXTURE_RESIDENCY_GROUPS - 1);
		expect(() => groups.id('one too many', 'assets.loadTexture')).toThrow('E1226');
		groups.beginSetup();
		expect(groups.named).toBe(0b1);
		expect(groups.known('waited')).toBeUndefined();
	});

	test('keeps a group busy from a load’s start to its end, and a call that waits keeps every group busy', () => {
		const { groups } = groupsOf();
		groups.beginSetup();
		const first = groups.begin(undefined, 'assets.loadTexture');
		const detail = groups.begin('detail', 'assets.loadGltf');
		const again = groups.begin('detail', 'assets.loadGltf');
		expect(groups.loads).toBe(0b11);
		first.end();
		first.end();
		expect(groups.loads).toBe(0b10);
		detail.end();
		expect(groups.loads).toBe(0b10);
		again.end();
		expect(groups.loads).toBe(0);
		const release = groups.holdCall();
		expect(groups.loads).toBe(0b11);
		release();
		release();
		expect(groups.loads).toBe(0);
	});

	test('a load of a freed scene counts nothing in the next scene', () => {
		const { groups } = groupsOf();
		groups.beginSetup();
		const old = groups.begin(undefined, 'assets.loadTexture');
		const release = groups.holdCall();
		groups.beginSetup();
		const fresh = groups.begin(undefined, 'assets.loadTexture');
		old.end();
		release();
		expect(groups.loads).toBe(0b1);
		fresh.end();
		expect(groups.loads).toBe(0);
	});

	test('counts a first view’s load that started in the setup and lands after it ends', async () => {
		const { groups, reports } = groupsOf();
		groups.beginSetup();
		const load = groups.begin(undefined, 'assets.loadTexture');
		load.expect('/late.ktx2');
		groups.endSetup();
		const texture = fakeTexture(7);
		load.decodedTexture(texture, '/late.ktx2');
		load.end();
		texture.uploaded = true;
		groups.poll();
		await settle();
		expect(lastOf(reports, 'decode', 'first-view')).toMatchObject({ done: 1, total: 1 });
		expect(lastOf(reports, 'upload', 'first-view')).toMatchObject({ done: 1, total: 1 });
	});

	test('the first view takes no new load after the setup, and a later group takes loads at any time', async () => {
		const { groups, reports } = groupsOf();
		groups.beginSetup();
		groups.endSetup();
		await settle();
		const sent = reports.length;
		const first = groups.begin(undefined, 'assets.loadTexture');
		first.expect('/after.png');
		first.failedTexture('/after.png');
		first.end();
		await settle();
		expect(reports.length).toBe(sent);
		const detail = groups.begin('detail', 'assets.loadTexture');
		detail.expect('/detail.png');
		const texture = fakeTexture(9);
		detail.decodedTexture(texture, '/detail.png');
		await settle();
		expect(lastOf(reports, 'decode', 'detail')).toMatchObject({ done: 1, total: 1 });
		expect(lastOf(reports, 'upload', 'detail')).toMatchObject({ done: 0, total: 1 });
		texture.uploaded = true;
		groups.poll();
		await settle();
		expect(lastOf(reports, 'upload', 'detail')).toMatchObject({ done: 1, total: 1 });
	});

	test('puts a texture that a load makes into its group, and one that it shares into the earlier group', () => {
		const { groups, moves } = groupsOf();
		groups.beginSetup();
		const detail = groups.begin('detail', 'assets.loadGltf');
		detail.trackUpload(fakeTexture(4), '/a.png');
		detail.trackShared(fakeTexture(5), '/b.png');
		expect(moves).toEqual(['set 4 1', 'join 5 1']);
		groups.beginSetup();
		detail.trackUpload(fakeTexture(6), '/c.png');
		expect(moves).toEqual(['set 4 1', 'join 5 1']);
	});

	test('a wait for a group refuses options that it does not take', () => {
		expect(() => checkResidentOptions(undefined, 'engine.resident')).not.toThrow();
		expect(() => checkResidentOptions({}, 'engine.resident')).not.toThrow();
		expect(() => checkResidentOptions({ full: true }, 'engine.resident')).toThrow(
			'E1213: engine.resident() got the option "full", which a wait for a residency group does not take.',
		);
		expect(() => checkResidentOptions(3, 'engine.resident')).toThrow('E1213');
		expect(() => checkResidentOptions(null, 'engine.resident')).toThrow('E1213');
	});
});
