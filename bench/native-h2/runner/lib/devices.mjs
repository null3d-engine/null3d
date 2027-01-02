// The device matrix for the H2 benchmark. The app devices are the four real phones and tablets
// that the study asks for. The browser devices are the fallback run in a cloud browser, which gives
// the JIT upper bound.

/** A phone or tablet that the benchmark app runs on. */
export const APP_DEVICES = [
	{
		key: 'iphone17',
		platform: 'ios',
		device: 'iPhone 17',
		osVersion: '26',
		runtimeFallback: 'JavaScriptCore (no JIT)',
	},
	{
		key: 'ipadpro13',
		platform: 'ios',
		device: 'iPad Pro 13 (2025)',
		osVersion: '26',
		runtimeFallback: 'JavaScriptCore (no JIT)',
	},
	{
		key: 'galaxys24',
		platform: 'android',
		device: 'Samsung Galaxy S24',
		osVersion: '16',
		runtimeFallback: 'JavaScriptCore (JIT off)',
	},
	{
		key: 'pixel9',
		platform: 'android',
		device: 'Google Pixel 9',
		osVersion: '16',
		runtimeFallback: 'JavaScriptCore (JIT off)',
	},
];

/** A phone whose own browser the fallback run uses. */
export const BROWSER_DEVICES = [
	{
		key: 'iphone17-safari',
		platform: 'ios',
		device: 'iPhone 17',
		osVersion: '26',
		browser: 'safari',
	},
	{
		key: 'galaxys24-chrome',
		platform: 'android',
		device: 'Samsung Galaxy S24',
		osVersion: '16',
		browser: 'chrome',
	},
];

/** The system and version of a device, as the results file names it. */
export const osText = ({ platform, osVersion }) =>
	`${platform === 'ios' ? 'iOS' : 'Android'} ${osVersion}`;

/** A device's system, version and browser, as people read it. */
export const deviceLabel = (device) =>
	[device.device, osText(device), device.browser].filter(Boolean).join(', ');

/** The devices that the keys pick, or every device when no key is given. */
export function pickDevices(keys, devices) {
	if (!keys || keys.length === 0) return [...devices];
	const wanted = new Set(keys);
	const known = new Set(devices.map((device) => device.key));
	const unknown = keys.filter((key) => !known.has(key));
	if (unknown.length > 0)
		throw new Error(
			`no such device: ${unknown.join(', ')}; use ${devices.map((device) => device.key).join(', ')}`,
		);
	return devices.filter((device) => wanted.has(device.key));
}

/**
 * The driver's options that start the benchmark app with the session: the start data of the Android
 * app, or the arguments of the iOS app. `scene` asks for the scene run.
 */
export function launchOf({ platform }, { intentArguments, scene }) {
	if (platform === 'ios') return scene ? { processArguments: { args: ['--scene'], env: {} } } : {};
	const given = [intentArguments, scene && '--ez scene true'].filter(Boolean).join(' ');
	return given ? { optionalIntentArguments: given } : {};
}
