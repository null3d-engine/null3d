// TestMu AI, once LambdaTest: the account's credentials, the capabilities of a session on one device
// of the device list, and the REST calls that read the account's limits and its devices and mark a
// session passed or failed. The username and access key come from two files in the home folder,
// and travel only in an Authorization header. Every text that leaves this module for a log goes
// through the account's redactor first.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type CloudBrowser, type CloudDevice, isMobile } from './cloud-devices.ts';
import { CloudSessions } from './cloud-sessions.ts';
import { webDriver } from './webdriver.ts';

/** The WebDriver hubs that start sessions: one for real phones and tablets, one for desktops. */
export const MOBILE_HUB_URL = 'https://mobile-hub.lambdatest.com/wd/hub';
export const DESKTOP_HUB_URL = 'https://hub.lambdatest.com/wd/hub';
/** The REST API for web sessions, on phones and desktops alike. */
export const API_URL = 'https://api.lambdatest.com/automation/api/v1';
/** The REST API that lists the real phones and tablets. */
export const DEVICES_URL = 'https://mobile-api.lambdatest.com/mobile-automation/api/v1';
/** The environment variable that holds the open tunnel's name, which the tunnel script sets. */
export const TUNNEL_VARIABLE = 'TUNNEL_NAME';
/** How long a session stays open without a command, in seconds. */
export const IDLE_TIMEOUT_SECONDS = 300;
/** How long a session may wait for a busy device, in seconds: the least that the service accepts. */
const QUEUE_TIMEOUT_SECONDS = 300;
/** The longest reason text that the driver sends with a session's status. */
const REASON_LENGTH = 255;
/** The service's data centres, each with real devices of its own. */
const REGIONS = ['us', 'eu', 'ap'] as const;

export interface Credentials {
	user: string;
	key: string;
}

/** The files that hold the account's username and access key, under the home folder. */
export const USER_FILE = '.testmu-user';
export const KEY_FILE = '.testmu';

/**
 * Reads the account's username and access key from their files in `home`. Each file must exist,
 * hold a value, and be readable by its owner only.
 */
export function readCredentials(home = homedir()): Credentials {
	const read = (name: string, what: string) => {
		const path = join(home, name);
		let mode: number;
		try {
			mode = statSync(path).mode;
		} catch {
			throw new Error(`no TestMu ${what}: put it in ~/${name}, then run chmod 600 ~/${name}`);
		}
		if ((mode & 0o077) !== 0)
			throw new Error(`~/${name} can be read by other users: run chmod 600 ~/${name}`);
		const value = readFileSync(path, 'utf8').trim();
		if (!value) throw new Error(`~/${name} is empty: put the TestMu ${what} in it`);
		return value;
	};
	return { user: read(USER_FILE, 'username'), key: read(KEY_FILE, 'access key') };
}

/** The Authorization header for the account. */
export const authHeaders = ({ user, key }: Credentials) => ({
	authorization: `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}`,
});

/** Removes the account's access key, username and Authorization value from a text. */
export function redactor(credentials: Credentials): (text: string) => string {
	const secrets = [
		credentials.key,
		authHeaders(credentials).authorization.slice('Basic '.length),
		credentials.user,
	].filter((secret) => secret.length >= 4);
	return (text) => secrets.reduce((clean, secret) => clean.replaceAll(secret, '***'), text);
}

/** What a session's capabilities name besides the device. */
export interface SessionNames {
	/** The build that groups a run's sessions on the dashboard. */
	build: string;
	/** The session's name: the runner's name. */
	session: string;
	/** The name of the open tunnel that the session's pages come through. */
	tunnel: string;
	/** Whether the cloud keeps the session's network log. */
	networkLogs?: boolean;
}

/** The service's name of each desktop browser. */
const BROWSER_NAMES: Readonly<Record<CloudBrowser, string>> = {
	chrome: 'Chrome',
	edge: 'MicrosoftEdge',
	safari: 'Safari',
};

/** The service's name of a desktop's system, such as `Windows 11` or `macOS Tahoe`. */
const platformOf = ({ os, osVersion }: CloudDevice) => `${os} ${osVersion}`;

/**
 * The W3C capabilities of a session on one device of the list, through the tunnel. A phone or
 * tablet is a real one, and a desktop runs its newest browser. The session records video. The
 * capabilities hold no credentials: those go in the Authorization header.
 */
export function capabilities(device: CloudDevice, names: SessionNames): Record<string, unknown> {
	const mobile = isMobile(device);
	return {
		...(mobile
			? { platformName: device.os, browserName: device.browser }
			: { browserName: BROWSER_NAMES[device.browser], browserVersion: 'latest' }),
		'LT:Options': {
			w3c: true,
			...(mobile
				? {
						isRealMobile: true,
						platformName: device.os,
						deviceName: device.device,
						platformVersion: device.osVersion,
						queueTimeout: QUEUE_TIMEOUT_SECONDS,
					}
				: { platformName: platformOf(device) }),
			tunnel: true,
			tunnelName: names.tunnel,
			build: names.build,
			name: names.session,
			idleTimeout: IDLE_TIMEOUT_SECONDS,
			video: true,
			...(names.networkLogs && { network: true }),
		},
	};
}

/** How many of the account's web sessions may run at once, and how many run now. */
export interface Usage {
	max_concurrency: number;
	running: number;
}

/** One real phone or tablet that the service lists. */
export interface ListedDevice {
	deviceName: string;
	platformName: string;
	platformVersion: string;
}

/** One desktop system that the service lists, with its browsers. */
export interface ListedDesktop {
	platform: string;
	browsers: { browser_name: string }[];
}

/** Every device and desktop that the service lists. */
export interface Listed {
	devices: ListedDevice[];
	desktops: ListedDesktop[];
}

/** The REST calls that the driver makes. */
export interface TestMuApi {
	usage(): Promise<Usage>;
	listed(): Promise<Listed>;
	/** The session's page on the service's dashboard, or undefined when the service does not know it yet. */
	link(id: string): Promise<string | undefined>;
	/** Marks a session passed or failed, with a reason, also after the session ended. */
	mark(id: string, passed: boolean, reason: string): Promise<void>;
}

/** The REST API for an account, with errors cleaned by the account's redactor. */
export function testMuApi(
	credentials: Credentials,
	{ api = API_URL, devices = DEVICES_URL } = {},
): TestMuApi {
	const redact = redactor(credentials);
	const call = async <T>(method: 'GET' | 'PATCH', url: string, body?: unknown): Promise<T> => {
		const { pathname } = new URL(url);
		let response: Response;
		let text: string;
		try {
			response = await fetch(url, {
				method,
				headers: { 'content-type': 'application/json', ...authHeaders(credentials) },
				...(body !== undefined && { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(60_000),
			});
			text = await response.text();
		} catch (e) {
			throw new Error(redact(`TestMu's API did not answer ${pathname}: ${(e as Error).message}`));
		}
		if (response.status === 401)
			throw new Error(
				`TestMu refused the credentials in ~/${USER_FILE} and ~/${KEY_FILE} for ${pathname}`,
			);
		if (!response.ok)
			throw new Error(
				redact(`TestMu's API answered ${pathname} with ${response.status}: ${text.slice(0, 300)}`),
			);
		return JSON.parse(text) as T;
	};
	const sessionUrl = (id: string) => `${api}/sessions/${encodeURIComponent(id)}`;
	return {
		usage: async () => (await call<{ data: Usage }>('GET', `${api}/org/concurrency`)).data,
		listed: async () => {
			const [platforms, ...lists] = await Promise.all([
				call<{ platforms: { Desktop: ListedDesktop[] } }>('GET', `${api}/platforms`),
				...REGIONS.flatMap((region) =>
					['ios', 'android'].map((os) =>
						call<ListedDevice[]>('GET', `${devices}/list?region=${region}&os=${os}`),
					),
				),
			]);
			return { devices: lists.flat(), desktops: platforms.platforms.Desktop };
		},
		link: async (id) => {
			const { data } = await call<{ data?: { test_id?: string } }>('GET', sessionUrl(id));
			return data?.test_id && `https://automation.lambdatest.com/test?testID=${data.test_id}`;
		},
		mark: async (id, passed, reason) => {
			await call('PATCH', sessionUrl(id), {
				status_ind: passed ? 'passed' : 'failed',
				reason: reason.slice(0, REASON_LENGTH),
			});
		},
	};
}

/**
 * How many sessions to run at once: one, or the number asked for, at most the account's free
 * sessions. Throws when every session of the account is in use. The service gives its separate limit
 * for real phones only on its dashboard, and holds a phone session over that limit in its queue.
 */
export function parallelSessions(usage: Usage, asked = 1): number {
	const free = usage.max_concurrency - usage.running;
	if (free < 1)
		throw new Error(
			`all ${usage.max_concurrency} parallel web sessions of the TestMu account are in use; end them on TestMu's dashboard, or wait`,
		);
	return Math.min(asked, free);
}

/**
 * What is wrong with these devices against the service's lists, as one line for each device that
 * they lack, with the nearest names that they have. Empty when the lists have every device.
 */
export function deviceProblems(devices: readonly CloudDevice[], listed: Listed): string[] {
	const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
	const unique = (texts: string[]) => [...new Set(texts)].sort();
	return devices.flatMap((device): string[] => {
		if (!isMobile(device)) {
			const platform = platformOf(device);
			const desktop = listed.desktops.find((entry) => same(entry.platform, platform));
			if (!desktop) return [`${device.runner}: TestMu has no ${platform}`];
			const browser = BROWSER_NAMES[device.browser];
			return desktop.browsers.some((entry) => same(entry.browser_name, browser))
				? []
				: [`${device.runner}: TestMu has no ${browser} on ${platform}`];
		}
		const name = device.device ?? '';
		const onSystem = listed.devices.filter((entry) => same(entry.platformName, device.os));
		const versions = unique(
			onSystem.filter((entry) => entry.deviceName === name).map((entry) => entry.platformVersion),
		);
		if (versions.includes(device.osVersion)) return [];
		if (versions.length > 0)
			return [
				`${device.runner}: TestMu has ${name} on ${device.os} ${versions.join(', ')}, not ${device.osVersion}`,
			];
		const line = name.toLowerCase().split(' ').slice(0, 2).join(' ');
		const near = unique(
			onSystem
				.filter((entry) => entry.deviceName.toLowerCase().startsWith(line))
				.map((entry) => `${entry.deviceName} ${entry.platformVersion}`),
		);
		return [
			`${device.runner}: TestMu has no real ${name} on ${device.os}${near.length > 0 ? `; near names: ${near.join(', ')}` : ''}`,
		];
	});
}

/** The WebDriver client for each kind of device. */
export function testMuDrivers(credentials: Credentials) {
	const [mobile, desktop] = [MOBILE_HUB_URL, DESKTOP_HUB_URL].map((hub) =>
		webDriver(hub, authHeaders(credentials), redactor(credentials)),
	) as [ReturnType<typeof webDriver>, ReturnType<typeof webDriver>];
	return (device: CloudDevice) => (isMobile(device) ? mobile : desktop);
}

/** The session manager for a run on TestMu, whose sessions belong to one build and use one tunnel. */
export function testMuSessions(
	devices: readonly CloudDevice[],
	credentials: Credentials,
	names: Omit<SessionNames, 'session'>,
	log: (line: string) => void = console.log,
): CloudSessions {
	const { link, mark } = testMuApi(credentials);
	return new CloudSessions(
		new Map(devices.map((device) => [device.runner, device])),
		{
			driver: testMuDrivers(credentials),
			capabilities: (device, session) => capabilities(device, { ...names, session }),
			link,
			mark,
		},
		log,
	);
}
