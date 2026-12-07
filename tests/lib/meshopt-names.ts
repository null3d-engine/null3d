// A binary glTF file compressed by meshopt under each name of meshopt's extension, for the tests
// of the commands that read either name. glTF-Transform writes the older EXT_meshopt_compression
// name only, so the copy under the Khronos name KHR_meshopt_compression is the same bytes with the
// name replaced. It imports nothing but Node's file module.
import { writeFileSync } from 'node:fs';

const OLDER = 'EXT_meshopt_compression';
const NEWER = 'KHR_meshopt_compression';

/**
 * Writes a binary glTF file that requires EXT_meshopt_compression to `<stem>-ext.glb`, and its
 * copy that requires KHR_meshopt_compression to `<stem>-khr.glb`. The two names have one length,
 * so the copy's chunk lengths still hold. Returns the two paths.
 */
export function writeMeshoptCopies(bytes: Uint8Array, stem: string) {
	const text = Buffer.from(bytes).toString('latin1');
	if (!text.includes(OLDER)) throw new Error(`the file does not name ${OLDER}`);
	const older = `${stem}-ext.glb`;
	const newer = `${stem}-khr.glb`;
	writeFileSync(older, bytes);
	writeFileSync(newer, Buffer.from(text.replaceAll(OLDER, NEWER), 'latin1'));
	return { older, newer };
}
