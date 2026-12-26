import { describe, expect, it } from 'bun:test';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildModules } from './build-addon-wasm';

/**
 * A checkout, another build folder, and a stub `cargo` first on the PATH that writes a file
 * for each package it builds, which holds the compiler options it was given, into the folder that
 * cargo itself would use: `--target-dir`, else `CARGO_TARGET_DIR`, else the checkout's `target`. The
 * environment names the other folder, as in a copy whose shell shares one build folder.
 */
function withStubCargo(run: (checkout: string, elsewhere: string) => void): void {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-addon-wasm-'));
	const bin = join(folder, 'bin');
	const checkout = join(folder, 'checkout');
	const elsewhere = join(folder, 'elsewhere');
	for (const made of [bin, checkout, elsewhere]) mkdirSync(made);
	writeFileSync(
		join(bin, 'cargo'),
		`#!/bin/sh
dir="\${CARGO_TARGET_DIR:-$PWD/target}"
packages=""
while [ $# -gt 0 ]; do
	case "$1" in
		--target-dir) dir="$2"; shift ;;
		--package) packages="$packages $(printf '%s' "$2" | tr - _)"; shift ;;
	esac
	shift
done
mkdir -p "$dir/wasm32-unknown-unknown/release"
for name in $packages; do
	printf '%s' "$CARGO_ENCODED_RUSTFLAGS" > "$dir/wasm32-unknown-unknown/release/$name.wasm"
done
`,
	);
	chmodSync(join(bin, 'cargo'), 0o755);
	const before = { path: process.env.PATH, target: process.env.CARGO_TARGET_DIR };
	process.env.PATH = `${bin}:${before.path ?? ''}`;
	process.env.CARGO_TARGET_DIR = elsewhere;
	try {
		run(checkout, elsewhere);
	} finally {
		process.env.PATH = before.path;
		if (before.target === undefined) delete process.env.CARGO_TARGET_DIR;
		else process.env.CARGO_TARGET_DIR = before.target;
		rmSync(folder, { recursive: true, force: true });
	}
}

describe('buildModules', () => {
	it("reads each module from the checkout's own build folder, which cargo wrote", () =>
		withStubCargo((checkout) => {
			const modules = buildModules(checkout, ['-Ca', '-Cb'], undefined);
			expect(modules.map(({ crate }) => crate)).toEqual([
				'null3d-wind-wasm',
				'null3d-water-wasm',
				'null3d-particles-wasm',
				'null3d-leaves-wasm',
				'null3d-cloth-wasm',
			]);
			for (const { crate, path } of modules) {
				expect(path.startsWith(join(checkout, 'target'))).toBe(true);
				const wide = crate === 'null3d-cloth-wasm' ? '\x1f-Ctarget-feature=+simd128' : '';
				expect(readFileSync(path, 'utf8')).toBe(`-Ca\x1f-Cb${wide}`);
			}
		}));

	it('builds into the folder that the override names, and reads each module from it', () =>
		withStubCargo((checkout, elsewhere) => {
			const other = join(elsewhere, 'shared');
			for (const { path } of buildModules(checkout, [], other)) {
				expect(path.startsWith(other)).toBe(true);
				expect(existsSync(path)).toBe(true);
			}
			expect(existsSync(join(checkout, 'target'))).toBe(false);
		}));
});
