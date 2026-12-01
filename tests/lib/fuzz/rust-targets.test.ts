// The names that `bun run fuzz --target` takes for the Rust targets, checked against the tests of
// the null3d-fuzz crate and against the TypeScript targets: a name that neither list holds would
// run nothing and report no faults, so the command must refuse it.

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUST_TARGETS, unknownTargets } from './rust-targets.ts';

const TESTS_FILE = join(import.meta.dirname, '../../../crates/null3d-fuzz/tests/targets.rs');

test('the Rust target names are the tests of the crate', () => {
	const source = readFileSync(TESTS_FILE, 'utf8');
	const tests = [...source.matchAll(/#\[test\]\s*fn\s+(\w+)\s*\(/g)].map((match) => match[1]);
	expect(tests.sort()).toEqual(RUST_TARGETS.map((name) => name.replaceAll('-', '_')).sort());
});

test('a target that neither side has is unknown', () => {
	const typescript = ['gltf', 'tga'];
	expect(unknownTargets(typescript, ['gltf', 'tga', 'bvh', 'clip-request'])).toEqual([]);
	expect(unknownTargets(typescript, ['tgaa'])).toEqual(['tgaa']);
	expect(unknownTargets(typescript, ['clip_staging'])).toEqual(['clip_staging']);
});
