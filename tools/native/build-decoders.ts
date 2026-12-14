// Builds the native meshoptimizer decoder and level planner calls, and the Basis Universal
// transcoder, then compares them with the WebAssembly modules that the web build ships. Run from the
// repository root:
//   bun tools/native/build-decoders.ts            build for this computer and run the parity test
//   bun tools/native/build-decoders.ts --android [--abi x86_64]  build the static library for Android
//   bun tools/native/build-decoders.ts --sanitize build the host driver with ASan and UBSan, then
//                                                 run the parity and malformed-input tests
//
// The pinned sources download into target/native-decoders, which git ignores. The parity test sends
// the repository's meshopt test files and KTX2 test files through both decoders and requires equal
// bytes.
import { checkDecoderParity } from '../../tests/native/decoders.ts';
import { parseAndroidAbi } from '../build-native.ts';
import { buildNativeDecoders } from '../lib/native-decoders.ts';
import { refuseInQuietWindow } from '../lib/quiet-window.ts';

async function main(): Promise<void> {
	refuseInQuietWindow('The native decoder build');
	const android = process.argv.includes('--android');
	const sanitize = process.argv.includes('--sanitize');
	if (android && sanitize) throw new Error('--android and --sanitize cannot be used together');
	const abiIndex = process.argv.indexOf('--abi');
	if (abiIndex !== -1 && process.argv[abiIndex + 1] === undefined)
		throw new Error('--abi needs an Android ABI');
	const abi = parseAndroidAbi(abiIndex === -1 ? undefined : process.argv[abiIndex + 1]);
	if (abiIndex !== -1 && !android) throw new Error('--abi applies only with --android');
	const built = await buildNativeDecoders({ target: android ? 'android' : 'host', sanitize, abi });
	if (android) {
		console.log(`wrote ${built.library}`);
		return;
	}
	if (built.cli === undefined) throw new Error('the host decoder build wrote no test driver');
	const checks = await checkDecoderParity(built.cli);
	console.log(`the native meshopt and Basis output matches WebAssembly in all ${checks} checks`);
}

await main();
