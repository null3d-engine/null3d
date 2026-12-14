import { describe, expect, it } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './fixture';
import { checkNativeOutDir } from './native-out';

describe('the native build output guard', () => {
	it('refuses the repository root, source folders and ancestor folders', () => {
		const root = fixture({ 'examples/demo.txt': 'demo\n' });
		expect(() => checkNativeOutDir(root, root)).toThrow(/repository root/);
		expect(() => checkNativeOutDir(root, join(root, 'examples'))).toThrow(
			/dedicated native build output/,
		);
		expect(() => checkNativeOutDir(root, join(root, 'target'))).toThrow(
			/dedicated native build output/,
		);
		expect(() => checkNativeOutDir(root, join(root, '..'))).toThrow(/holds the repository/);
	});

	it('accepts dedicated native output folders and clears only previous build output', () => {
		const root = fixture({ 'target/native/creek/null3d-native.json': '{}\n' });
		expect(() => checkNativeOutDir(root, join(root, 'target/native/creek'))).not.toThrow();
		expect(() => checkNativeOutDir(root, join(root, 'target/native/other'))).not.toThrow();
		const foreign = join(fixture({ 'notes.txt': 'keep me\n' }));
		expect(() => checkNativeOutDir(foreign, join(root, 'target/native/outside'))).not.toThrow();
		expect(() => checkNativeOutDir(root, join(root, 'target/native'))).toThrow();
		expect(() => checkNativeOutDir(root, join(foreign, 'new-build'))).not.toThrow();
	});

	it('refuses an existing unrelated folder inside and outside the repository', () => {
		const root = fixture({});
		mkdirSync(join(root, 'target/native/creek'), { recursive: true });
		writeFileSync(join(root, 'target/native/creek/notes.txt'), 'keep me\n');
		expect(() => checkNativeOutDir(root, join(root, 'target/native/creek'))).toThrow(
			/not a previous native build/,
		);
		const outside = fixture({ 'notes.txt': 'keep me\n' });
		expect(() => checkNativeOutDir(root, outside)).toThrow(/not a previous native build/);
	});
});
