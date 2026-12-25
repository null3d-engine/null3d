// What a store reads from an Android app before it offers the app to a device: the features that
// the app's merged manifest asks for. A game inherits them from the null3D library's manifest, so a
// line that gets lost there opens the game to phones that cannot draw it, and a line too many hides
// it from phones that can.
/** The Vulkan version that Dawn needs, as Android writes versions: 1.1.0. */
const VULKAN_1_1 = 0x0040_1000;

/** The permission that lets an app reach network addresses. */
export const INTERNET_PERMISSION = 'android.permission.INTERNET';

/** True when a manifest's XML or `aapt2 dump badging` text declares `permission`. */
export function usesPermission(text: string, permission: string): boolean {
	const literal = permission.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`uses-permission[^\\n]*name=['"]${literal}['"]`).test(text);
}

/** The screen sizes that Android knows, all of which a package supports unless it says otherwise. */
const SCREENS = ['small', 'normal', 'large', 'xlarge'];

/** What a package asks of a device, from the text that `aapt2 dump badging` prints of it. */
export function storeFilterProblems(badging: string): string[] {
	const problems: string[] = [];
	const names = (kind: string) =>
		[...badging.matchAll(new RegExp(`^\\s*${kind}: name='([^']+)'`, 'gm'))].map(([, name]) => name);
	const values = (kind: string) =>
		[...badging.matchAll(new RegExp(`^\\s*${kind}:(.+)$`, 'gm'))].flatMap(([, list]) =>
			[...(list as string).matchAll(/'([^']+)'/g)].map(([, value]) => value as string),
		);
	const vulkan = Number(
		badging.match(
			/^\s*uses-feature: name='android\.hardware\.vulkan\.version' version='(\d+)'/m,
		)?.[1] ?? 0,
	);
	if (vulkan < VULKAN_1_1)
		problems.push(
			'it does not ask for Vulkan 1.1 as a required feature, so a store offers it to phones that the host refuses',
		);
	if (vulkan > VULKAN_1_1)
		problems.push(
			'it asks for a Vulkan version after 1.1, so a store hides it from phones that the host can use',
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
	const libraries = values('uses-library').concat(values('uses-native-library'));
	if (libraries.length)
		problems.push(
			`it requires the system library ${libraries.join(', ')}, so a store hides it from devices without it`,
		);
	const textures = values('supports-gl-texture');
	if (textures.length)
		problems.push(
			`it names the texture format ${textures.join(', ')}, so a store hides it from devices without it`,
		);
	const screens = values('supports-screens');
	const missing = SCREENS.filter((size) => !screens.includes(size));
	if (missing.length)
		problems.push(`it leaves out ${missing.join(', ')} screens, so a store hides it from those`);
	if (values('compatible-screens').length)
		problems.push('it lists its compatible screens, so a store hides it from every other screen');
	return problems;
}
