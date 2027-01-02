// What the tools that open a page of this computer in a cloud phone's Chrome share: the phone that the
// command names, the way through the tunnel to the page, and the prompts that stand before it.

import { regionOption } from '../../runner/lib/testmu.mjs';
import { sleep } from '../../runner/lib/util.mjs';

/** The address under which a cloud phone reaches a page of this computer, for a message. */
export const EXAMPLE_BASE = 'https://localhost.lambdatest.com:7431';

/**
 * The phone, the page address and the tunnel that a command names. Every run that opens a page needs
 * the last two. The program that holds the tunnel gives its name to the command that it starts.
 */
export function phoneOptions({ device, osVersion, region, base, tunnel, needsPage }) {
	const given = {
		phone: {
			device: device ?? 'Google Pixel 9',
			osVersion: osVersion ?? '16',
			region: regionOption(region),
		},
		base: base?.replace(/\/+$/, ''),
		tunnel: tunnel ?? process.env.TUNNEL_NAME,
	};
	if (needsPage && !given.base)
		throw new Error(`--base names the HTTPS address of the dev server, such as ${EXAMPLE_BASE}`);
	if (needsPage && !given.tunnel)
		throw new Error('--tunnel names the tunnel that leads the phone to this computer');
	return given;
}

/** Checks that the service can give the phone, and says where it is listed. */
export async function checkPhone(service, phone) {
	const region = await service.check(phone);
	const listed = region ? `listed in ${region}` : 'not listed now, so it may be busy';
	service.log(`phone: ${phone.device}, Android ${phone.osVersion}: ${listed}`);
}

/**
 * Chrome on the service's phones stops at this computer's development certificate, whatever the
 * session's options say. This goes on from Chrome's warning to the page, and the choice holds for the
 * session.
 */
const PASS_WARNING = `const warned = globalThis.location?.protocol === 'chrome-error:';
const link = warned && document.getElementById('proceed-link');
if (link) link.click();
return Boolean(link);`;

const ALLOW_TEXT =
	/wants to access other apps and services|access devices on your local network|local network/i;
const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';

/** The steps that each page on a phone needs, through the Appium client of the service. */
export function phoneChrome({ client, log }) {
	/** Taps Allow on the device's local network permission prompt, when one is up. */
	async function answerPrompt(session) {
		let previous;
		try {
			previous = await client.context(session);
		} catch {
			return false;
		}
		if (!previous) return false;
		try {
			if (previous !== 'NATIVE_APP') await client.setContext(session, 'NATIVE_APP');
			const source = await client.source(session);
			if (!ALLOW_TEXT.test(source)) return false;
			const found = await client.findElements(session, 'xpath', '//*[@text="Allow"]');
			for (const element of found) {
				const id =
					typeof element === 'string' ? element : (element?.ELEMENT ?? element?.[ELEMENT_KEY]);
				if (!id) continue;
				await client.clickElement(session, id);
				log('tapped Allow on the local network prompt');
				return true;
			}
			return false;
		} catch {
			return false;
		} finally {
			if (previous && previous !== 'NATIVE_APP') {
				try {
					await client.setContext(session, previous);
				} catch {}
			}
		}
	}

	/** Opens a page of this computer, past the certificate warning and the permission prompt. */
	async function openUrl(session, url) {
		await client.navigate(session, url);
		if (await client.execute(session, PASS_WARNING)) log('went on past the certificate warning');
		await answerPrompt(session);
	}

	/** Runs a script in the page until it returns the text of a JSON object that `done` accepts. */
	async function waitForJson(session, read, { label, timeoutMs, done = () => true }) {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const text = await client.execute(session, read);
			if (typeof text === 'string' && text.startsWith('{')) {
				const value = JSON.parse(text);
				if (done(value)) return value;
			}
			await answerPrompt(session);
			if (Date.now() >= deadline)
				throw new Error(`${label} timed out: ${JSON.stringify(text)?.slice(0, 400)}`);
			await sleep(1000);
		}
	}

	return { answerPrompt, openUrl, waitForJson };
}

/** The script that a page needs to hand over a canvas as a PNG, in the global of the given name. */
const handOver = (name, makeCanvas) => `(() => {
	globalThis.${name} = null;
	(async () => {
		try {
			const canvas = ${makeCanvas};
			const blob = await new Promise((resolve, reject) =>
				canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('the canvas gave no image'))), 'image/png'),
			);
			const reader = new FileReader();
			reader.onload = () => { globalThis.${name} = { width: canvas.width, height: canvas.height, data: reader.result }; };
			reader.onerror = () => { globalThis.${name} = { error: 'the image could not be read' }; };
			reader.readAsDataURL(blob);
		} catch (error) {
			globalThis.${name} = { error: String(error?.message ?? error) };
		}
	})();
	return true;
})();`;

const PAGE_CANVAS = `(() => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	return canvas;
})()`;

/** A canvas with the held frame as the engine read it back, without its alpha. */
const readBackCanvas = ({ width, height }) => `(() => {
	const held = globalThis.__null3dHold;
	if (!held?.pixels) throw new Error('the page holds no read-back picture');
	const pixels = Uint8ClampedArray.from(held.pixels);
	if (pixels.length !== ${width * height * 4})
		throw new Error('the read-back picture has ' + pixels.length + ' bytes');
	for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
	const board = document.createElement('canvas');
	board.width = ${width};
	board.height = ${height};
	const context = board.getContext('2d');
	if (!context) throw new Error('the page has no 2D context');
	context.putImageData(new ImageData(pixels, ${width}, ${height}), 0, 0);
	return board;
})()`;

const PNG_DATA = 'data:image/png;base64,';

/**
 * The bytes of a PNG of the page's canvas, or of the engine's read-back of the held frame. A
 * picture of another size than the one asked for is refused.
 */
export async function pagePicture({ client, chrome }, session, { size, readBack = false }) {
	const name = readBack ? '__phoneReadBack' : '__phoneCanvas';
	const what = readBack ? 'the read-back picture' : 'the canvas picture';
	await client.execute(session, handOver(name, readBack ? readBackCanvas(size) : PAGE_CANVAS));
	const picture = await chrome.waitForJson(
		session,
		`return globalThis.${name} ? JSON.stringify(globalThis.${name}) : "";`,
		{ label: what, timeoutMs: 120_000 },
	);
	if (picture.error) throw new Error(`${what} failed: ${picture.error}`);
	if (picture.width !== size.width || picture.height !== size.height)
		throw new Error(
			`${what} is ${picture.width} by ${picture.height}, not ${size.width} by ${size.height}`,
		);
	if (typeof picture.data !== 'string' || !picture.data.startsWith(PNG_DATA))
		throw new Error(`${what} holds no PNG data`);
	return Buffer.from(picture.data.slice(PNG_DATA.length), 'base64');
}

/** The answer of the page that asks Chrome for a WebGPU adapter. */
export async function preflightOf(chrome, session, url, waitSeconds) {
	await chrome.openUrl(session, url);
	return chrome.waitForJson(
		session,
		'return globalThis.__preflight ? JSON.stringify(globalThis.__preflight) : "";',
		{ label: 'the WebGPU preflight', timeoutMs: Math.min(waitSeconds, 180) * 1000 },
	);
}

/** The Chrome version named in a user agent string. */
export function chromeVersion(userAgent) {
	return /Chrome\/([0-9.]+)/.exec(String(userAgent ?? ''))?.[1] ?? null;
}

/** The phone's screen as a PNG with its size, or null when the phone gives none. */
export async function screenOf({ client, log }, session) {
	try {
		const bytes = Buffer.from((await client.screenshot(session)) ?? '', 'base64');
		if (bytes.length === 0) return null;
		const isPng = bytes.length >= 24 && bytes.toString('latin1', 1, 4) === 'PNG';
		return {
			bytes,
			facts: {
				width: isPng ? bytes.readUInt32BE(16) : null,
				height: isPng ? bytes.readUInt32BE(20) : null,
				bytes: bytes.length,
			},
		};
	} catch (error) {
		log(`the device screenshot failed: ${error.message}`);
		return null;
	}
}
