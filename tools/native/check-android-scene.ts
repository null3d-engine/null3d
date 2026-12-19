// Stops when the scene in the live Android app's assets did not come from this checkout's sources.
// The app's Gradle build runs it before it packs the assets. From the repository root:
//   bun tools/native/check-android-scene.ts --library <libnull3d_native.so>
import { join, resolve } from 'node:path';
import { refuseOldScene, STAGED_SCENE } from '../lib/native-scene';

const ROOT = join(import.meta.dir, '../..');
const at = process.argv.indexOf('--library');
const library = at === -1 ? undefined : process.argv[at + 1];
if (library === undefined) throw new Error('--library needs the native library that the app packs');
try {
	const scene = refuseOldScene(ROOT, join(ROOT, STAGED_SCENE), resolve(ROOT, library));
	console.log(`scene: ${scene.files}`);
} catch (error) {
	console.error((error as Error).message);
	process.exit(1);
}
