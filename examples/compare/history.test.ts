// A live comparison moves between its own addresses in place of the current history entry, so the
// browser's Back leaves the run instead of stepping through each engine switch and walkthrough step.
// The website's close button relies on that: it returns to the comparison's page with one Back.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(join(import.meta.dir, '..', 'compare-page.ts'), 'utf8');

describe('comparison page history', () => {
	it('never adds a history entry when it moves to another of its addresses', () => {
		expect(source).not.toMatch(/location\.(search|href|hash)\s*=(?!=)/);
		expect(source).not.toMatch(/location\.assign\(/);
		expect(source).not.toMatch(/history\.pushState\(/);
	});
});
