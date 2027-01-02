// The devices that TestMu AI runs the device runner on: tiers A and B of the device guide
// (.dev/devices.md), as TestMu's lists name them. Each entry is one runner, named
// tm<device>-<browser>. Where TestMu lacks a device of the guide's table, the entry names the
// stand-in and says why.
//
// TestMu's Windows machines have no GPU: their browsers draw with a software renderer, which gives
// no WebGPU adapter. So the Windows runners may lack WebGPU, and their runs test the WebGL2 path in
// software and the clear failure of each WebGPU page.

/** The name by which the service's devices reach this computer, through its tunnel. */
export const TUNNEL_HOST = 'localhost.lambdatest.com';

/** A tier of the device guide: A for each gate and release, B for each milestone. */
export type CloudTier = 'A' | 'B';

/** The browsers that the runners use. TestMu's Android phones offer Chrome, and its iPhones and iPads Safari. */
export type CloudBrowser = 'chrome' | 'edge' | 'safari';

export type CloudOs = 'android' | 'ios' | 'Windows' | 'macOS';

export interface CloudDevice {
	/** The runner's name, `tm<device>-<browser>`, which the runner page and the results use. */
	runner: string;
	tier: CloudTier;
	/** TestMu's name of the phone or tablet; desktops have none. */
	device?: string;
	os: CloudOs;
	/** The system's version as TestMu names it, such as `15`, `26`, `11` or `Sequoia`. */
	osVersion: string;
	browser: CloudBrowser;
	/** The device's browser has no core WebGPU, so its WebGPU pages skip instead of failing. */
	allowNoWebgpu?: true;
	/** Why this entry stands in for another device of the guide's tier. */
	standIn?: string;
	/**
	 * The device's model number, as a phone's runners on the local network are named, such as
	 * `sm-s921b`. Image tests then compare with the references that the manifest keeps for it.
	 */
	model?: string;
}

/** The system and its version that a session asks for, in the words of the record of tested devices. */
export function cloudSystem({ os, osVersion, device }: CloudDevice): string {
	const name = { android: 'Android', ios: 'iOS', Windows: 'Windows', macOS: 'macOS' }[os];
	return `${device?.startsWith('iPad') ? 'iPadOS' : name} ${osVersion}`;
}

/** The phones and tablets, whose sessions run on real devices. */
export const isMobile = (device: CloudDevice) => device.os === 'android' || device.os === 'ios';

export const CLOUD_DEVICES: readonly CloudDevice[] = [
	{
		runner: 'tmiphone17-safari',
		tier: 'A',
		device: 'iPhone 17',
		os: 'ios',
		osVersion: '26',
		browser: 'safari',
	},
	{
		runner: 'tmiphone18pro-safari',
		tier: 'A',
		device: 'iPhone 18 Pro',
		os: 'ios',
		osVersion: '27',
		browser: 'safari',
	},
	{
		runner: 'tmipadpro13-safari',
		tier: 'A',
		device: 'iPad Pro 13 (2025)',
		os: 'ios',
		osVersion: '26',
		browser: 'safari',
	},
	{
		runner: 'tmiphone16-safari',
		tier: 'A',
		device: 'iPhone 16',
		os: 'ios',
		osVersion: '18',
		browser: 'safari',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmgalaxys25-chrome',
		tier: 'A',
		device: 'Galaxy S25',
		os: 'android',
		osVersion: '15',
		browser: 'chrome',
	},
	{
		runner: 'tmpixel10-chrome',
		tier: 'A',
		device: 'Pixel 10',
		os: 'android',
		osVersion: '16',
		browser: 'chrome',
	},
	{
		runner: 'tmpixel9-chrome',
		tier: 'A',
		device: 'Pixel 9',
		os: 'android',
		osVersion: '16',
		browser: 'chrome',
	},
	{
		runner: 'tmgalaxytaba9plus-chrome',
		tier: 'A',
		device: 'Galaxy Tab A9+',
		os: 'android',
		osVersion: '15',
		browser: 'chrome',
		allowNoWebgpu: true,
		standIn:
			'TestMu has no Redmi Note 12 4G; the Tab A9+ has an Adreno 619, of the same Adreno 6xx line, and little memory, though Chrome gives it core WebGPU',
	},
	{
		runner: 'tmwin11-chrome',
		tier: 'A',
		os: 'Windows',
		osVersion: '11',
		browser: 'chrome',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmipad10-safari',
		tier: 'B',
		device: 'iPad 10.9 (2022)',
		os: 'ios',
		osVersion: '27',
		browser: 'safari',
	},
	{
		runner: 'tmiphone15-safari',
		tier: 'B',
		device: 'iPhone 15',
		os: 'ios',
		osVersion: '26',
		browser: 'safari',
	},
	{
		runner: 'tmiphone14-safari',
		tier: 'B',
		device: 'iPhone 14',
		os: 'ios',
		osVersion: '18',
		browser: 'safari',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmgalaxys24-chrome',
		tier: 'B',
		device: 'Galaxy S24',
		os: 'android',
		osVersion: '16',
		browser: 'chrome',
		allowNoWebgpu: true,
		model: 'sm-s921b',
	},
	{
		runner: 'tmpixel7-chrome',
		tier: 'B',
		device: 'Pixel 7',
		os: 'android',
		osVersion: '13',
		browser: 'chrome',
	},
	{
		runner: 'tmgalaxytabs12plus-chrome',
		tier: 'B',
		device: 'Galaxy Tab S12+',
		os: 'android',
		osVersion: '17',
		browser: 'chrome',
		standIn: 'TestMu has no Galaxy Tab S11; the Tab S12+ is the next model of the same line',
	},
	{
		runner: 'tmgalaxytabs9-chrome',
		tier: 'B',
		device: 'Galaxy Tab S9',
		os: 'android',
		osVersion: '14',
		browser: 'chrome',
		standIn:
			'TestMu has no Galaxy Tab S8 or S9 FE; the Tab S9 is the nearest tablet with an Adreno 7xx GPU',
	},
	{
		runner: 'tmoppoa96-chrome',
		tier: 'B',
		device: 'Oppo A96',
		os: 'android',
		osVersion: '11',
		browser: 'chrome',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmpixel11-chrome',
		tier: 'B',
		device: 'Pixel 11',
		os: 'android',
		osVersion: '17',
		browser: 'chrome',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmwin11-edge',
		tier: 'B',
		os: 'Windows',
		osVersion: '11',
		browser: 'edge',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmmacsequoia-safari',
		tier: 'B',
		os: 'macOS',
		osVersion: 'Sequoia',
		browser: 'safari',
		allowNoWebgpu: true,
	},
	{
		runner: 'tmmactahoe-safari',
		tier: 'B',
		os: 'macOS',
		osVersion: 'Tahoe',
		browser: 'safari',
		allowNoWebgpu: true,
	},
];

/** The device list's entry for a runner, or undefined when the list has none. */
export const cloudDevice = (runner: string) =>
	CLOUD_DEVICES.find((device) => device.runner === runner);
