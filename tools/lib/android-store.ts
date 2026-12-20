// What a store reads from an Android app before it offers the app to a device: the features that
// the app's merged manifest asks for. A game inherits them from the null3D library's manifest, so a
// line that gets lost there opens the game to phones that cannot draw it, and a line too many hides
// it from phones that can.
/** The Vulkan version that Dawn needs, as Android writes versions: 1.1.0. */
const VULKAN_1_1 = 0x0040_1000;

/** What a package asks of a device, from the text that `aapt2 dump badging` prints of it. */
export function storeFilterProblems(badging: string): string[] {
	const problems: string[] = [];
	const names = (kind: string) =>
		[...badging.matchAll(new RegExp(`^\\s*${kind}: name='([^']+)'`, 'gm'))].map(([, name]) => name);
	const vulkan = badging.match(
		/^\s*uses-feature: name='android\.hardware\.vulkan\.version' version='(\d+)'/m,
	)?.[1];
	if (Number(vulkan) !== VULKAN_1_1)
		problems.push(
			'it does not ask for Vulkan 1.1 as a required feature, so a store offers it to phones that the host refuses',
		);
	if (!names('uses-feature-not-required').includes('android.hardware.touchscreen'))
		problems.push(
			'it does not say that a touch screen is optional, so a store hides it from devices without one',
		);
	if (/^\s*uses-gl-es:/m.test(badging))
		problems.push('it asks for a version of OpenGL ES, which the host does not use');
	const more = names('uses-feature').filter((name) => name !== 'android.hardware.vulkan.version');
	if (more.length)
		problems.push(`it also requires ${more.join(', ')}, so a store hides it from more devices`);
	return problems;
}
