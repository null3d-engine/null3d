// The device matrix for the H2 benchmark. The app devices are the four real phones and tablets
// that the study asks for, as App Automate's own devices list names them. The browser devices
// are the fallback run in a cloud browser, which gives the JIT upper bound.

import { PROJECT_NAME } from './api.mjs';

/** A phone or tablet that the benchmark app runs on. */
export const APP_DEVICES = [
	{
		key: 'iphone17',
		platform: 'ios',
		device: 'iPhone 17',
		osVersion: '26',
		automationName: 'XCUITest',
		runtimeFallback: 'JavaScriptCore (no JIT)',
	},
	{
		key: 'ipadpro13',
		platform: 'ios',
		device: 'iPad Pro 13 2025',
		osVersion: '26',
		automationName: 'XCUITest',
		runtimeFallback: 'JavaScriptCore (no JIT)',
	},
	{
		key: 'galaxys24',
		platform: 'android',
		device: 'Samsung Galaxy S24',
		osVersion: '16.0',
		automationName: 'UiAutomator2',
		runtimeFallback: 'JavaScriptCore (JIT off)',
	},
	{
		key: 'pixel9',
		platform: 'android',
		device: 'Google Pixel 9',
		osVersion: '17.0',
		automationName: 'UiAutomator2',
		runtimeFallback: 'JavaScriptCore (JIT off)',
	},
];

/** A cloud browser that the fallback run uses. */
export const BROWSER_DEVICES = [
	{
		key: 'iphone17-safari',
		device: 'iPhone 17',
		os: 'ios',
		osVersion: '26',
		browser: 'safari',
	},
	{
		key: 'galaxys24-chrome',
		device: 'Samsung Galaxy S24',
		os: 'android',
		osVersion: '16.0',
		browser: 'chrome',
	},
];

/** A device's system and version, as people read it. */
export function appDeviceLabel(device) {
	return `${device.device}, ${device.platform === 'ios' ? 'iOS' : 'Android'} ${device.osVersion}`;
}

/** A browser device's system, version and browser, as people read it. */
export function browserDeviceLabel(device) {
	return `${device.device}, ${device.os === 'ios' ? 'iOS' : 'Android'} ${device.osVersion}, ${device.browser}`;
}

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

/** The model words that a device name ends with, for finding a near name in a list. */
const modelWords = (name) => String(name).toLowerCase().split(' ').slice(-2).join(' ');

/**
 * What is wrong with these app devices against App Automate's devices list, as one line for each
 * device that the list lacks.
 */
export function appDeviceProblems(devices, listed) {
	const problems = [];
	for (const device of devices) {
		const exact = listed.find(
			(entry) =>
				entry?.os === device.platform &&
				entry?.device === device.device &&
				String(entry?.os_version) === device.osVersion,
		);
		if (exact) continue;
		const sameDevice = listed.filter(
			(entry) => entry?.os === device.platform && entry?.device === device.device,
		);
		if (sameDevice.length > 0) {
			const versions = [...new Set(sameDevice.map((entry) => entry.os_version))];
			problems.push(
				`${device.key}: App Automate has ${device.device} on ${device.platform} ${versions.join(', ')}, not ${device.osVersion}`,
			);
			continue;
		}
		const model = modelWords(device.device);
		const near = [
			...new Set(
				listed
					.filter(
						(entry) =>
							entry?.os === device.platform &&
							modelWords(entry?.device).includes(model.split(' ').at(-1)),
					)
					.map((entry) => `${entry.device} ${entry.os_version}`),
			),
		].slice(0, 6);
		problems.push(
			`${device.key}: App Automate has no ${device.platform} ${device.device}${near.length > 0 ? `; near names: ${near.join(', ')}` : ''}`,
		);
	}
	return problems;
}

/**
 * What is wrong with these browser devices against Automate's browser list, as one line for each
 * device that the list lacks.
 */
export function browserDeviceProblems(devices, listed) {
	const problems = [];
	for (const device of devices) {
		// The list names the platform's default browser `iphone` or `android`, while the session's
		// capability names it `safari` or `chrome`. A device and system are what the list must have.
		const exact = listed.find(
			(entry) =>
				String(entry?.os).toLowerCase() === device.os &&
				String(entry?.os_version) === device.osVersion &&
				entry?.device === device.device &&
				entry?.real_mobile === true,
		);
		if (exact) continue;
		const same = listed.filter(
			(entry) =>
				String(entry?.os).toLowerCase() === device.os &&
				entry?.device === device.device &&
				entry?.real_mobile === true,
		);
		const versions = [...new Set(same.map((entry) => entry.os_version))];
		problems.push(
			`${device.key}: Automate has no real ${device.device} on ${device.os} ${device.osVersion}${versions.length > 0 ? `; it has ${versions.join(', ')}` : ''}`,
		);
	}
	return problems;
}

/**
 * The App Automate capabilities of one session. The account travels in the options object, as
 * App Automate documents, and also in the Authorization header of the hub call.
 */
export function appCapabilities(device, appUrl, names, credentials, options = {}) {
	const intentArguments =
		device.platform === 'android'
			? [options.intentArguments, options.scene ? '--ez scene true' : undefined]
					.filter(Boolean)
					.join(' ') || undefined
			: undefined;
	return {
		platformName: device.platform,
		'appium:deviceName': device.device,
		'appium:platformVersion': device.osVersion,
		'appium:automationName': device.automationName,
		'appium:app': appUrl,
		'appium:autoLaunch': true,
		'appium:newCommandTimeout': 300,
		...(device.platform === 'android' &&
			intentArguments !== undefined && {
				'appium:optionalIntentArguments': intentArguments,
			}),
		...(device.platform === 'ios' &&
			options.scene && {
				'appium:processArguments': { args: ['--scene'], env: {} },
			}),
		'bstack:options': {
			userName: credentials.user,
			accessKey: credentials.key,
			projectName: PROJECT_NAME,
			buildName: names.build,
			sessionName: names.session,
			deviceLogs: true,
			networkLogs: false,
			video: true,
			debug: true,
			idleTimeout: 300,
		},
	};
}

/** The Automate capabilities of one mobile browser session. */
export function browserCapabilities(device, names, credentials, options = {}) {
	return {
		browserName: device.browser,
		acceptInsecureCerts: true,
		'bstack:options': {
			userName: credentials.user,
			accessKey: credentials.key,
			deviceName: device.device,
			osVersion: device.osVersion,
			realMobile: 'true',
			acceptInsecureCerts: 'true',
			projectName: PROJECT_NAME,
			buildName: names.build,
			sessionName: names.session,
			local: options.local ? 'true' : 'false',
			...(options.localIdentifier && { localIdentifier: options.localIdentifier }),
			idleTimeout: 300,
			video: true,
			consoleLogs: 'info',
		},
	};
}
