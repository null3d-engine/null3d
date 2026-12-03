// The sets of KTX2 files that a page may load, by the name that ?files= gives: `test`, the small
// files that the engine's tests ship, and `city`, the colour, normal and roughness maps of the
// sample content's city scene, which the server lists. The city's list comes from the dev server's
// samples cache, so a first request encodes the files that the cache lacks.
import { SAMPLE_TEXTURES_LIST } from '../../../tools/lib/sample-url';

/** The KTX2 test files: ETC1S, UASTC with alpha, and a size that takes no compressed format. */
export const TEST_TEXTURES = ['quarters-etc1s', 'quarters-uastc', 'ramp-uastc'].map(
	(name) => new URL(`../assets/textures/${name}.ktx2`, import.meta.url).href,
);

/** The addresses of the files that ?files= names. */
export async function textureAddresses(files: string): Promise<string[]> {
	if (files === 'test') return TEST_TEXTURES;
	if (files !== 'city') throw new Error(`?files=${files} names no set of files: use test or city`);
	const response = await fetch(SAMPLE_TEXTURES_LIST);
	if (!response.ok)
		throw new Error(`the server did not list the city's textures: ${response.status}`);
	const { textures } = (await response.json()) as { textures: string[] };
	return textures.map((path) => new URL(path, location.href).href);
}
