// Shows how a browser's WebGL2 blends the mip levels of a texture, as level-probe.mjs does for
// WebGPU in an app. It draws the same black and white levels and reads the pixels back.
//
//   node bench/native-h2/creek-frame/web/level-probe-webgl2.mjs                       this computer's Chrome
//   node bench/native-h2/creek-frame/web/level-probe-webgl2.mjs --phone "Samsung Galaxy S24" --os-version 16.0
//   ... --out <file.json>   keeps the figures
//
// The page needs nothing from the network: the script that the driver runs holds the whole probe.

import { resolve } from 'node:path';
import { HUB_URL } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { browserCapabilities } from '../../runner/lib/devices.mjs';
import { buildStamp, writeJson } from '../../runner/lib/util.mjs';
import { describeRow, LEVELS_DRAWN, PER_LEVEL, rowOf, STEP } from './level-blend.mjs';
import { launch, option } from './page.mjs';

/** Runs in the page. It returns the red channel of each row's pixels and what the page draws on. */
function probe([PER_LEVEL, LEVELS_DRAWN, STEP]) {
	const [SIZE, LEVELS] = [512, 10];
	const canvas = document.createElement('canvas');
	const gl = canvas.getContext('webgl2', { antialias: false });
	if (!gl) return { error: 'the page has no WebGL2' };
	const etc = gl.getExtension('WEBGL_compressed_texture_etc');
	const astc = gl.getExtension('WEBGL_compressed_texture_astc');
	const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
	const info = gl.getExtension('WEBGL_debug_renderer_info');
	const bytes = (list) => new Uint8Array(list);
	const color = (on) => (on ? [255, 255, 255, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 255, 255, 0, 0]);
	const alpha = (on) => [on ? 255 : 0, 0, 0, 0, 0, 0, 0, 0];
	const extent = [0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
	const etcRgba = (on) => bytes([...alpha(on), ...color(on)]);
	const etcRgb = (on) => bytes(color(on));
	const astcBlock = (on) => bytes([...extent, ...Array(8).fill(on ? 255 : 0)]);
	const formats = {
		rgba8unorm: { format: gl.RGBA8 },
		'rgba8unorm-srgb': { format: gl.SRGB8_ALPHA8 },
		'etc2-rgba8unorm': etc && { format: etc.COMPRESSED_RGBA8_ETC2_EAC, block: etcRgba },
		'etc2-rgba8unorm-srgb': etc && {
			format: etc.COMPRESSED_SRGB8_ALPHA8_ETC2_EAC,
			block: etcRgba,
		},
		'etc2-rgb8unorm': etc && { format: etc.COMPRESSED_RGB8_ETC2, block: etcRgb },
		'etc2-rgb8unorm-srgb': etc && { format: etc.COMPRESSED_SRGB8_ETC2, block: etcRgb },
		'astc-4x4-unorm': astc && { format: astc.COMPRESSED_RGBA_ASTC_4x4_KHR, block: astcBlock },
		'astc-4x4-unorm-srgb': astc && {
			format: astc.COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR,
			block: astcBlock,
		},
	};
	const compile = (read) => {
		const program = gl.createProgram();
		for (const [type, code] of [
			[
				gl.VERTEX_SHADER,
				`#version 300 es
				void main() { gl_Position = vec4(float(gl_VertexID & 1) * 4. - 1., float(gl_VertexID >> 1) * 4. - 1., 0., 1.); }`,
			],
			[
				gl.FRAGMENT_SHADER,
				`#version 300 es
				precision highp float;
				uniform sampler2D map;
				uniform bool readsAlpha;
				out vec4 color;
				void main() {
					float level = floor(gl_FragCoord.x / ${STEP}.) * ${STEP}. / ${PER_LEVEL}.;
					float rate = exp2(level) / ${SIZE}.;
					vec2 uv = gl_FragCoord.xy * rate;
					vec4 texel = ${read};
					color = vec4(vec3(readsAlpha ? texel.a : texel.r), 1.);
				}`,
			],
		]) {
			const shader = gl.createShader(type);
			gl.shaderSource(shader, code);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
				throw new Error(gl.getShaderInfoLog(shader));
			gl.attachShader(program, shader);
		}
		gl.linkProgram(program);
		return program;
	};
	const implicit = compile('texture(map, uv)');
	const named = compile('textureLod(map, uv, level)');
	const [width, height] = [PER_LEVEL * LEVELS_DRAWN, 4];
	const target = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, target);
	gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
	gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
	gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
	gl.viewport(0, 0, width, height);
	const rows = [];
	const draw = (name, program, anisotropy, readsAlpha, mip) => {
		gl.useProgram(program);
		gl.uniform1i(gl.getUniformLocation(program, 'readsAlpha'), readsAlpha ? 1 : 0);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, anisotropy);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		const pixels = new Uint8Array(width * 4);
		gl.readPixels(0, 2, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		rows.push({ name, red: Array.from({ length: width }, (_, x) => pixels[x * 4]) });
	};
	for (const [name, kind] of Object.entries(formats)) {
		if (!kind) {
			rows.push({ name, red: null });
			continue;
		}
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		gl.texStorage2D(gl.TEXTURE_2D, LEVELS, kind.format, SIZE, SIZE);
		for (let level = 0; level < LEVELS; level++) {
			const side = Math.max(1, SIZE >> level);
			const on = level % 2 === 1;
			if (kind.block) {
				const block = kind.block(on);
				const count = Math.ceil(side / 4) ** 2;
				const data = new Uint8Array(block.length * count);
				for (let k = 0; k < count; k++) data.set(block, k * block.length);
				gl.compressedTexSubImage2D(gl.TEXTURE_2D, level, 0, 0, side, side, kind.format, data);
			} else {
				const data = new Uint8Array(side * side * 4).fill(on ? 255 : 0);
				gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, data);
			}
		}
		const blend = gl.LINEAR_MIPMAP_LINEAR;
		draw(name, implicit, 1, false, blend);
		draw(`${name}, anisotropy 2`, implicit, 2, false, blend);
		draw(`${name}, level named`, named, 1, false, blend);
		if (name.includes('rgba')) draw(`${name}, alpha`, implicit, 1, true, blend);
		if (name === 'rgba8unorm')
			draw('control: the nearest mip filter', implicit, 1, false, gl.LINEAR_MIPMAP_NEAREST);
	}
	return {
		userAgent: navigator.userAgent,
		renderer: gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
		glError: gl.getError(),
		rows,
	};
}

/** The row shape that the page draws and the scoring reads. */
const SHAPE = [PER_LEVEL, LEVELS_DRAWN, STEP];

async function onThisComputer() {
	const { browser, page } = await launch(960, 540);
	try {
		return await page.evaluate(probe, SHAPE);
	} finally {
		await browser.close();
	}
}

async function onPhone(device, osVersion) {
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
	const phone = { os: 'android', browser: 'chrome', device, osVersion };
	const names = { build: `level probe ${buildStamp()}`, session: `${device} WebGL2 level probe` };
	const session = await client.newSession(browserCapabilities(phone, names, credentials));
	try {
		const result = await client.execute(session, `return (${probe})(arguments[0])`, [SHAPE]);
		return { session, device, osVersion, ...result };
	} finally {
		await client.deleteSession(session);
	}
}

const phone = option('--phone');
const result = phone ? await onPhone(phone, option('--os-version')) : await onThisComputer();
if (result.error) throw new Error(result.error);
const rows = result.rows.map(({ name, red }) =>
	red ? rowOf(name, (x) => red[x]) : { name, verdict: 'the device does not offer it' },
);
console.log(`${result.renderer}\n${result.userAgent}\nGL error ${result.glError}`);
for (const row of rows) console.log(row.curve ? describeRow(row) : `${row.name}: ${row.verdict}`);
if (option('--out')) writeJson(resolve(option('--out')), { ...result, rows });
