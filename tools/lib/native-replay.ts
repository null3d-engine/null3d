// Builds the Rust replay static library that the native host links for draw-list replay.
import { join } from 'node:path';
import { ANDROID_TARGETS, type AndroidAbi, ndkTools, run } from '../build-native.ts';
import { rustMachine } from './rust-remap.ts';

const ROOT = join(import.meta.dirname, '../..');
const ANDROID_API = 29;

/** Builds the replay static library for this computer or an Android ABI. */
export async function buildNativeReplay({
	target = 'host',
	abi = 'arm64-v8a',
}: {
	target?: 'host' | 'android';
	abi?: AndroidAbi;
} = {}): Promise<{ readonly library: string }> {
	const command = [
		'cargo',
		'build',
		'--release',
		'-p',
		'null3d-replay',
		'--target-dir',
		join(ROOT, 'target'),
	];
	if (target === 'host') {
		await run(command);
		return { library: join(ROOT, 'target/release/libnull3d_replay.a') };
	}
	const rustTarget = ANDROID_TARGETS[abi];
	const tools = ndkTools();
	const linker = join(tools, `${rustTarget}${ANDROID_API}-clang`);
	const remap = rustMachine(ROOT);
	const linkerVariable = `CARGO_TARGET_${rustTarget.toUpperCase().replaceAll('-', '_')}_LINKER`;
	await run([...command, '--target', rustTarget], {
		[linkerVariable]: linker,
		CARGO_ENCODED_RUSTFLAGS: remap.options.join('\x1f'),
	});
	return { library: join(ROOT, 'target', rustTarget, 'release/libnull3d_replay.a') };
}
