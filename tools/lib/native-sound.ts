// What every build of the native sound mixer compiles: its sources, and the place of the ear
// measurements that its headphone panner holds. The Android library lists the same in its
// CMakeLists.txt.
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');

/** The mixer's sources, which need no platform around them. */
export const MIXER_SOURCES: readonly string[] = [
	'audio_nodes',
	'real_fft',
	'hrtf_panner',
	'audio_decode',
	'audio_mixer',
].map((name) => join(ROOT, `native/host/${name}.cpp`));

/** The licences of the code and the measurements in the mixer, which every app carries. */
export const SOUND_NOTICES = join(ROOT, 'native/third_party/chromium-audio/SOUND-NOTICES.txt');

/** The compiler's flag that names the file of the ear measurements. */
export const EAR_FILE_FLAG = `-DNULL3D_EAR_FILE="${join(ROOT, 'native/third_party/chromium-audio/composite.wav')}"`;
