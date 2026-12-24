// The island compares the sample files that it was built with against the ones that a build serves.
// `tools/lib/samples.test.ts` holds the island's list to the repository's pin.
import { describe, expect, it } from 'bun:test';
import { samplesUnlike } from '../../lib/samples';

describe("the island's sample files", () => {
	it('report a file that changed and a file that is missing', () => {
		const list = { 'sources/a.glb': '01', 'sources/b.glb': '02', 'sources/c.glb': '03' };
		const build = { 'sources/a.glb': '01', 'sources/b.glb': '99' };
		expect(samplesUnlike(list, build)).toEqual(['sources/b.glb', 'sources/c.glb']);
	});

	it('are not compared by a build that knows no hashes', () => {
		expect(samplesUnlike({ 'sources/a.glb': '01' }, {})).toEqual([]);
	});
});
