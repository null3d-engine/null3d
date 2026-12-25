import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEY_CODES } from '../../packages/engine/src/shared/key-codes.ts';

const ROOT = join(import.meta.dir, '../..');
const SOURCE = readFileSync(
	join(ROOT, 'platforms/android/lib/src/main/java/dev/null3d/nativehost/SceneInput.java'),
	'utf8',
);

// Android has key codes F1 through F12 only.
const unsupported = new Set(Array.from({ length: 12 }, (_, index) => `F${index + 13}`));

describe('Android scene input key map', () => {
	test('covers every shared key that Android can report', () => {
		const literals = new Set(
			[...SOURCE.matchAll(/return "([A-Za-z0-9]+)"/g)].map((match) => match[1]),
		);
		for (const prefix of ['Key', 'Digit', 'F', 'Numpad']) literals.delete(prefix);
		const ranges = [
			...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => `Key${letter}`),
			...Array.from({ length: 10 }, (_, digit) => `Digit${digit}`),
			...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
			...Array.from({ length: 10 }, (_, digit) => `Numpad${digit}`),
		];
		const expected = KEY_CODES.filter((code) => !unsupported.has(code));
		expect([...new Set([...literals, ...ranges])].sort()).toEqual([...expected].sort());
	});

	test('maps the international keys through shared names', () => {
		for (const code of ['IntlBackslash', 'IntlRo', 'IntlYen', 'Lang1', 'Lang2'])
			expect(SOURCE).toContain(`"${code}"`);
		expect(SOURCE).toContain('scanCode == 86');
	});
});
