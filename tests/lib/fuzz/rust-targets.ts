// The names that `bun run fuzz --target` takes for the Rust targets, whose tests are in
// `crates/null3d-fuzz/tests/targets.rs`. `tests/lib/fuzz/rust-targets.test.ts` reads that file's
// test names and checks this list agrees, so a new Rust target is named here in the same change.

/** The Rust targets, by the names that `--target` takes. */
export const RUST_TARGETS: readonly string[] = [
	'bvh',
	'drawlist',
	'patch-tree',
	'clip-request',
	'clip-staging',
	'mesh-bvh-request',
	'blocker-request',
	'environment-source',
];

/** The requested names that neither the TypeScript targets nor the Rust ones have. */
export function unknownTargets(
	typescript: readonly string[],
	requested: readonly string[],
): string[] {
	const known = [...typescript, ...RUST_TARGETS];
	return requested.filter((name) => !known.includes(name));
}
