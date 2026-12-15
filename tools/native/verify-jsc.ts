// Verifies one built libjsc.so against its build manifest, pinned inputs, 16 KB page alignment and
// builder hash, and optionally checks its exported C API symbols. Run from the repository root:
//   bun tools/native/verify-jsc.ts --abi x86_64 [--symbols] [--allow-unpinned]

import { join } from 'node:path';
import { ndkTools } from '../build-native.ts';
import { checkJscExports, type JscAbi, verifyJscBuild } from '../lib/jsc-build.ts';

const ROOT = join(import.meta.dir, '../..');
const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const at = args.indexOf(name);
	if (at === -1) return undefined;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
};
const abi = (option('--abi') ?? 'arm64-v8a') as JscAbi;
if (abi !== 'arm64-v8a' && abi !== 'x86_64') throw new Error(`unknown Android ABI ${abi}`);
const engineDir = join(ROOT, 'bench/native-h2/jsc-choice/engines/webkit2545');
const library = option('--library') ?? join(engineDir, 'jniLibs', abi, 'libjsc.so');
const manifestPath = option('--manifest') ?? join(engineDir, 'build-manifest.json');
const verifySymbols = args.includes('--symbols');
const allowUnpinned = args.includes('--allow-unpinned');
const verified = verifyJscBuild({
	root: ROOT,
	abi,
	library,
	manifestPath,
	allowUnpinned,
});
if (verifySymbols) checkJscExports(library, ROOT, ndkTools());
console.log(
	`libjsc ${abi}: ${verified.bytes} bytes, SHA-256 ${verified.sha256} from ${verified.builderOs}${verified.pinned ? '' : ' (unpinned bootstrap)'}`,
);
if (!verified.pinned) {
	console.warn(
		`libjsc ${abi} has no pinned hash for ${verified.builderOs}; review this bootstrap build, then add ${verified.sha256} to JSC_PINNED_SHA256 in tools/lib/jsc-build.ts`,
	);
}
