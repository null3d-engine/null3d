// A budget file of the asset commands: classes of models, matched by globs of their paths, each
// with the limits that its images must meet, and exceptions that waive a limit for named images
// with a reason. It also sets limits on a scene's load, for each class and for the whole scene,
// in the first view and in all, and limits on a page's start, for every timing profile or for one.
// `assets audit` checks a folder of models against one, `assets budget` a scene, and `bench start`
// a page's start. The file is JSON, so a project's own tools can write it from their registry of
// models.
import { readFileSync } from 'node:fs';
import { UsageError } from '../args.js';
import { START_MARKS } from '../bench/marks.js';
import { PROFILE_NAMES } from '../bench/profiles.js';
import { shownPath } from '../text.js';

/**
 * The limits of a class, or the defaults of every class. A limit that is not set is not checked.
 *
 * @typedef {object} Rules
 * @property {number | Readonly<Record<string, number>>} [maxSize] The largest side of each image
 *   in texels: one figure, or one for each map role with `default` for the others.
 * @property {number} [maxBlackShare] The largest share of pure black texels, from 0 to 1, in each
 *   base color map.
 * @property {readonly string[]} [imageTypes] The MIME types that an image may have.
 * @property {boolean} [embeddedImages] False when no image may be stored inside a model.
 * @property {boolean} [unreferencedImages] False when every image must be read by a material.
 * @property {number} [maxImageBytes] The most bytes that a class's images may take, each stored
 *   image once.
 */

/**
 * A rule of a class whose limits apply to the images that some materials read.
 *
 * @typedef {object} MaterialRules
 * @property {(name: string) => boolean} matches True for a material name that the entry names.
 * @property {Pick<Rules, 'maxSize' | 'maxBlackShare'>} rules
 */

/**
 * The limits of one part of a scene's load: what it downloads, what its textures hold on each GPU
 * path, and what it draws. A limit that is not set is not checked.
 *
 * @typedef {object} LoadLimitSet
 * @property {number} [downloadBytes] The bytes of the files that it downloads, each file once.
 * @property {Partial<Record<GpuPath, number>>} [residentBytes] The bytes that its textures hold
 *   in GPU memory on each GPU path, by the path's name.
 * @property {Partial<Record<GpuPath, number>>} [copyBytes] The bytes of the copies of its
 *   textures' texels that the phones and tablets of each path keep after the upload.
 * @property {number} [pipelines] The render pipelines that its draws need, on WebGPU and on WebGL2
 *   each.
 * @property {number} [triangles] The triangles of its placed models.
 * @property {number} [draws] The draws of its placed models, one for each primitive of each
 *   placed node.
 */

/**
 * The load limits of a class or of a whole scene: for the models of the first view, and for every
 * model.
 *
 * @typedef {object} LoadLimits
 * @property {LoadLimitSet} [firstView]
 * @property {LoadLimitSet} [scene]
 * @property {number} [memoryMaximumMiB] The most memory that the page gives the engine, in MiB,
 *   which the scene's engine memory is checked against. Only the file's top `load` takes it.
 * @property {GpuPath[]} [gpuPaths] The GPU paths that the project supports. A check on another
 *   path is reported, and cannot fail. Every path when it is not set. Only the file's top `load`
 *   takes it.
 */

/**
 * A class of models.
 *
 * @typedef {object} BudgetClass
 * @property {string} name
 * @property {(path: string) => boolean} matches True for a model path that the class takes.
 * @property {Rules} rules The class's limits, the file's defaults included.
 * @property {MaterialRules[]} materials
 * @property {LoadLimits} load The limits of the class's part of a scene's load.
 */

/**
 * A waived limit: the images of some models that do not fail one rule, and why.
 *
 * @typedef {object} BudgetException
 * @property {ImageRule} rule
 * @property {(path: string) => boolean} models
 * @property {(name: string) => boolean} images
 * @property {string} reason
 */

/**
 * The limits of a page's start. A limit that is not set is not checked.
 *
 * @typedef {object} StartLimits
 * @property {Partial<Record<StartMark, number>>} maxMs The latest time of each named readiness
 *   mark, in milliseconds from the page's navigation.
 * @property {number} [maxPipelines] The most pipelines that the first frame may build.
 * @property {number} [maxFirstFrameBytes] The most bytes that the requests which ended before the
 *   first frame may transfer.
 */

/**
 * The `start` section of a budget file.
 *
 * @typedef {object} StartBudget
 * @property {StartLimits} limits The limits under every profile.
 * @property {Partial<Record<ProfileName, StartLimits>>} profiles The limits under one profile, each
 *   in place of the same limit under every profile.
 */

/**
 * A budget file as the commands use it.
 *
 * @typedef {object} Budget
 * @property {string} path
 * @property {BudgetClass[]} classes In the file's order, which is the order of matching.
 * @property {Rules} rules The defaults, which a model that no class takes meets.
 * @property {BudgetException[]} exceptions
 * @property {StartBudget | undefined} start The limits of a page's start, when the file sets them.
 * @property {LoadLimits} load The limits of a whole scene's load.
 */

/** @import { StartMark } from '../bench/marks.js' */
/** @import { ProfileName } from '../bench/profiles.js' */

/** The rules that each image meets on its own. */
export const IMAGE_RULES = /** @type {const} */ ([
	'maxSize',
	'maxBlackShare',
	'imageTypes',
	'embeddedImages',
	'unreferencedImages',
]);

/** @typedef {(typeof IMAGE_RULES)[number]} ImageRule */

/** The rules that a class's images meet together. */
export const CLASS_RULES = /** @type {const} */ (['maxImageBytes']);

/** @typedef {(typeof CLASS_RULES)[number]} ClassRule */

/**
 * The GPU paths that a scene's texture memory is counted for, by the compressed formats that a
 * device of each has, in the order that reports list them.
 */
export const GPU_PATHS = /** @type {const} */ ({
	bc7: { families: { bc: true }, devices: 'desktop GPUs' },
	astc: {
		families: { astc: true, etc2: true },
		devices: 'phones and tablets with ASTC, and Macs on WebGPU',
	},
	etc2: { families: { etc2: true }, devices: 'phones without ASTC' },
	rgba8: { families: {}, devices: 'devices without compressed formats' },
});

/** @typedef {keyof typeof GPU_PATHS} GpuPath */

/**
 * The kinds of device, each with the GPU paths that it takes. A phone or a tablet keeps a copy of
 * each texture's texels after their upload, so its textures come back after the GPU is lost
 * (`keepTextureCopies`). Other devices free the texels, a Mac on the astc path among them.
 */
export const DEVICE_CLASSES = /** @type {const} */ ({
	phones: {
		name: 'phones and tablets',
		paths: /** @type {readonly GpuPath[]} */ (['astc', 'etc2']),
		copies: true,
	},
	desktops: {
		name: 'desktops and laptops',
		paths: /** @type {readonly GpuPath[]} */ (['bc7', 'astc', 'rgba8']),
		copies: false,
	},
});

/** @typedef {keyof typeof DEVICE_CLASSES} DeviceClass */

/**
 * True for a GPU path that devices which keep copies take: its copy bytes stand beside its GPU
 * bytes.
 *
 * @param {GpuPath} path
 */
export const keepsCopies = (path) =>
	Object.values(DEVICE_CLASSES).some((devices) => devices.copies && devices.paths.includes(path));

/** The limits that a part of a scene's load may set. */
export const LOAD_LIMITS = /** @type {const} */ ([
	'downloadBytes',
	'residentBytes',
	'copyBytes',
	'pipelines',
	'triangles',
	'draws',
]);

/** @typedef {(typeof LOAD_LIMITS)[number]} LoadLimit */

/** The parts of a scene's load that limits apply to. */
export const LOAD_PARTS = /** @type {const} */ (['firstView', 'scene']);

/** The rules that an entry of a class's materials may set. */
const MATERIAL_RULES = new Set(['maxSize', 'maxBlackShare']);

/**
 * The map roles: the texture slots of glTF's materials and of the Khronos material extensions,
 * each named without its `Texture` ending.
 */
export const MAP_ROLES = new Set([
	'baseColor',
	'metallicRoughness',
	'normal',
	'occlusion',
	'emissive',
	'clearcoat',
	'clearcoatRoughness',
	'clearcoatNormal',
	'sheenColor',
	'sheenRoughness',
	'transmission',
	'thickness',
	'specular',
	'specularColor',
	'iridescence',
	'iridescenceThickness',
	'anisotropy',
	'diffuseTransmission',
	'diffuseTransmissionColor',
	'diffuse',
	'specularGlossiness',
	'lightMap',
	'lightMapDirection',
]);

/** The image types that `imageTypes` may list. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/ktx2']);

/**
 * A pattern for a glob: `*` matches any text within one folder, `**` any folders, `**` followed by
 * a slash none or more of them, and `?` one character. Every other character matches itself.
 *
 * @param {string} glob
 * @param {boolean} [ignoreCase] True to match letters of either case.
 */
export function globPattern(glob, ignoreCase = false) {
	let source = '';
	for (let i = 0; i < glob.length; i++) {
		const c = /** @type {string} */ (glob[i]);
		if (c === '*' && glob[i + 1] === '*') {
			i++;
			if (glob[i + 1] === '/') {
				i++;
				source += '(?:.*/)?';
			} else source += '.*';
		} else if (c === '*') source += '[^/]*';
		else if (c === '?') source += '[^/]';
		else source += c.replace(/[\\^$.|+()[\]{}]/g, '\\$&');
	}
	return new RegExp(`^${source}$`, ignoreCase ? 'i' : '');
}

/**
 * A test that passes a text that any of the globs matches.
 *
 * @param {readonly string[]} globs
 * @param {boolean} [ignoreCase] True to match letters of either case.
 * @returns {(text: string) => boolean}
 */
export function globsMatch(globs, ignoreCase = false) {
	const patterns = globs.map((glob) => globPattern(glob, ignoreCase));
	return (text) => patterns.some((pattern) => pattern.test(text));
}

/**
 * Reads the parts of a budget file, and names its file in each mistake.
 *
 * @param {string} file The file, for messages.
 */
function checker(file) {
	/** @param {string} where @param {string} what @param {unknown} value */
	const fail = (where, what, value) => {
		throw new UsageError(
			`its budget file ${shownPath(file)}: ${where} takes ${what}, not ${JSON.stringify(value)}`,
		);
	};
	const check = {
		fail,
		/**
		 * An object, with only the keys that `known` holds.
		 *
		 * @param {string} where
		 * @param {unknown} value
		 * @param {ReadonlySet<string>} known
		 * @returns {Record<string, unknown>}
		 */
		object(where, value, known) {
			if (typeof value !== 'object' || value === null || Array.isArray(value))
				fail(where, 'an object', value);
			const entries = /** @type {Record<string, unknown>} */ (value);
			for (const key of Object.keys(entries))
				if (!known.has(key))
					throw new UsageError(
						`its budget file ${shownPath(file)}: ${where} has "${key}", which is not one of its keys: ${[...known].join(', ')}`,
					);
			return entries;
		},
		/** @param {string} where @param {unknown} value */
		text(where, value) {
			if (typeof value !== 'string' || value.trim() === '') fail(where, 'some text', value);
			return /** @type {string} */ (value);
		},
		/** @param {string} where @param {unknown} value @returns {string[]} */
		globs(where, value) {
			const list = typeof value === 'string' ? [value] : value;
			if (!Array.isArray(list) || list.length === 0 || list.some((g) => typeof g !== 'string'))
				fail(where, 'a glob or a list of globs, such as "models/props/**"', value);
			return /** @type {string[]} */ (list);
		},
		/** @param {string} where @param {unknown} value */
		side(where, value) {
			if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 1)
				fail(where, 'a whole number of texels from 1, such as 1024', value);
			return /** @type {number} */ (value);
		},
		/** @param {string} where @param {unknown} value */
		bytes(where, value) {
			if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0)
				fail(where, 'a whole number of bytes from 0, such as 52428800', value);
			return /** @type {number} */ (value);
		},
		/** @param {string} where @param {unknown} value */
		count(where, value) {
			if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0)
				fail(where, 'a whole number from 0, such as 24', value);
			return /** @type {number} */ (value);
		},
		/** @param {string} where @param {unknown} value */
		ms(where, value) {
			if (typeof value !== 'number' || !(value >= 0 && Number.isFinite(value)))
				fail(where, 'a number of milliseconds from 0, such as 20000', value);
			return /** @type {number} */ (value);
		},
		/** @param {string} where @param {unknown} value */
		mebibytes(where, value) {
			if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 1)
				fail(where, 'a whole number of MiB from 1, such as 1280', value);
			return /** @type {number} */ (value);
		},
		/** @param {string} where @param {unknown} value @returns {GpuPath[]} */
		gpuPaths(where, value) {
			const names = Object.keys(GPU_PATHS);
			if (
				!Array.isArray(value) ||
				value.length === 0 ||
				value.some((path, k) => !names.includes(path) || value.indexOf(path) !== k)
			)
				fail(where, `a list of GPU paths from ${names.join(', ')}, each once`, value);
			return /** @type {GpuPath[]} */ (value);
		},
		/** @param {string} where @param {unknown} value */
		share(where, value) {
			if (typeof value !== 'number' || !(value >= 0 && value <= 1))
				fail(where, 'a share from 0 to 1, such as 0.005', value);
			return /** @type {number} */ (value);
		},
		/** @param {string} where @param {unknown} value */
		flag(where, value) {
			if (typeof value !== 'boolean') fail(where, 'true or false', value);
			return /** @type {boolean} */ (value);
		},
	};
	return check;
}

/**
 * The limits that an object of a budget file sets.
 *
 * @param {ReturnType<typeof checker>} check
 * @param {string} where
 * @param {Record<string, unknown>} entries
 * @returns {Rules}
 */
function readRules(check, where, entries) {
	/** @type {Rules} */
	const rules = {};
	if (entries.maxSize !== undefined) {
		const value = entries.maxSize;
		if (typeof value !== 'object' || value === null || Array.isArray(value))
			rules.maxSize = check.side(`${where}.maxSize`, value);
		else {
			const roles = check.object(`${where}.maxSize`, value, new Set(['default', ...MAP_ROLES]));
			/** @type {Record<string, number>} */
			const sizes = {};
			for (const [role, side] of Object.entries(roles))
				sizes[role] = check.side(`${where}.maxSize.${role}`, side);
			rules.maxSize = sizes;
		}
	}
	if (entries.maxBlackShare !== undefined)
		rules.maxBlackShare = check.share(`${where}.maxBlackShare`, entries.maxBlackShare);
	if (entries.imageTypes !== undefined) {
		const types = entries.imageTypes;
		if (!Array.isArray(types) || types.length === 0 || types.some((type) => !IMAGE_TYPES.has(type)))
			check.fail(
				`${where}.imageTypes`,
				`a list of image types from ${[...IMAGE_TYPES].join(', ')}`,
				types,
			);
		rules.imageTypes = /** @type {string[]} */ (types);
	}
	if (entries.embeddedImages !== undefined)
		rules.embeddedImages = check.flag(`${where}.embeddedImages`, entries.embeddedImages);
	if (entries.unreferencedImages !== undefined)
		rules.unreferencedImages = check.flag(
			`${where}.unreferencedImages`,
			entries.unreferencedImages,
		);
	if (entries.maxImageBytes !== undefined)
		rules.maxImageBytes = check.bytes(`${where}.maxImageBytes`, entries.maxImageBytes);
	return rules;
}

/** The keys of an object of limits. */
const RULE_KEYS = [...IMAGE_RULES, ...CLASS_RULES];

/** The limits that the start section sets, under every profile and under one. */
const START_LIMIT_KEYS = ['maxMs', 'maxPipelines', 'maxFirstFrameBytes'];

/**
 * The limits of a start that an object of the start section sets.
 *
 * @param {ReturnType<typeof checker>} check
 * @param {string} where
 * @param {Record<string, unknown>} entries
 * @returns {StartLimits}
 */
function readStartLimits(check, where, entries) {
	/** @type {StartLimits} */
	const limits = { maxMs: {} };
	if (entries.maxMs !== undefined) {
		const marks = check.object(`${where}.maxMs`, entries.maxMs, new Set(START_MARKS));
		for (const [mark, ms] of Object.entries(marks))
			limits.maxMs[/** @type {StartMark} */ (mark)] = check.ms(`${where}.maxMs.${mark}`, ms);
	}
	if (entries.maxPipelines !== undefined)
		limits.maxPipelines = check.count(`${where}.maxPipelines`, entries.maxPipelines);
	if (entries.maxFirstFrameBytes !== undefined)
		limits.maxFirstFrameBytes = check.bytes(
			`${where}.maxFirstFrameBytes`,
			entries.maxFirstFrameBytes,
		);
	return limits;
}

/**
 * The start section of a budget file: its limits under every profile, and its limits under each
 * profile that it names.
 *
 * @param {ReturnType<typeof checker>} check
 * @param {unknown} section
 * @returns {StartBudget}
 */
function readStartBudget(check, section) {
	const entries = check.object('start', section, new Set([...START_LIMIT_KEYS, 'profiles']));
	/** @type {StartBudget} */
	const start = { limits: readStartLimits(check, 'start', entries), profiles: {} };
	if (entries.profiles !== undefined) {
		const profiles = check.object('start.profiles', entries.profiles, new Set(PROFILE_NAMES));
		for (const [name, limits] of Object.entries(profiles)) {
			const where = `start.profiles.${name}`;
			start.profiles[/** @type {ProfileName} */ (name)] = readStartLimits(
				check,
				where,
				check.object(where, limits, new Set(START_LIMIT_KEYS)),
			);
		}
	}
	return start;
}

/**
 * The limits of a start under `profile`: the profile's own limits, and the limits under every
 * profile that it does not set.
 *
 * @param {StartBudget} start
 * @param {ProfileName} profile
 * @returns {StartLimits}
 */
export function startLimits({ limits, profiles }, profile) {
	const own = profiles[profile];
	if (!own) return limits;
	return {
		maxMs: { ...limits.maxMs, ...own.maxMs },
		maxPipelines: own.maxPipelines ?? limits.maxPipelines,
		maxFirstFrameBytes: own.maxFirstFrameBytes ?? limits.maxFirstFrameBytes,
	};
}

/** The load limits that take bytes for each GPU path. */
export const PATH_LIMITS = /** @type {const} */ (['residentBytes', 'copyBytes']);

/**
 * The bytes of a limit for each GPU path: one figure for every path, or an object of figures by
 * the path's name, with `default` for the paths that it does not name.
 *
 * @param {ReturnType<typeof checker>} check
 * @param {string} where
 * @param {unknown} value
 * @returns {Partial<Record<GpuPath, number>>}
 */
function pathBytes(check, where, value) {
	const paths = /** @type {GpuPath[]} */ (Object.keys(GPU_PATHS));
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		const bytes = check.bytes(where, value);
		return Object.fromEntries(paths.map((path) => [path, bytes]));
	}
	const byPath = check.object(where, value, new Set(['default', ...paths]));
	/** @type {Partial<Record<GpuPath, number>>} */
	const bytes = {};
	for (const path of paths) {
		const own = byPath[path] !== undefined;
		const given = own ? byPath[path] : byPath.default;
		if (given !== undefined) bytes[path] = check.bytes(`${where}.${own ? path : 'default'}`, given);
	}
	return bytes;
}

/**
 * The load limits that a `load` object sets: for each part, a byte total, a byte total for each
 * GPU path, or a count. The file's top `load` also takes the page's engine memory maximum and the
 * GPU paths that the project supports.
 *
 * @param {ReturnType<typeof checker>} check
 * @param {string} where
 * @param {unknown} value
 * @param {boolean} [top] True for the file's top `load`.
 * @returns {LoadLimits}
 */
function readLoad(check, where, value, top = false) {
	/** @type {LoadLimits} */
	const load = {};
	if (value === undefined) return load;
	const parts = check.object(
		where,
		value,
		new Set(top ? [...LOAD_PARTS, 'memoryMaximumMiB', 'gpuPaths'] : LOAD_PARTS),
	);
	if (parts.memoryMaximumMiB !== undefined)
		load.memoryMaximumMiB = check.mebibytes(`${where}.memoryMaximumMiB`, parts.memoryMaximumMiB);
	if (parts.gpuPaths !== undefined)
		load.gpuPaths = check.gpuPaths(`${where}.gpuPaths`, parts.gpuPaths);
	for (const part of LOAD_PARTS) {
		if (parts[part] === undefined) continue;
		const at = `${where}.${part}`;
		const entries = check.object(at, parts[part], new Set(LOAD_LIMITS));
		/** @type {LoadLimitSet} */
		const limits = {};
		if (entries.downloadBytes !== undefined)
			limits.downloadBytes = check.bytes(`${at}.downloadBytes`, entries.downloadBytes);
		for (const key of PATH_LIMITS)
			if (entries[key] !== undefined) limits[key] = pathBytes(check, `${at}.${key}`, entries[key]);
		for (const key of /** @type {const} */ (['pipelines', 'triangles', 'draws']))
			if (entries[key] !== undefined) limits[key] = check.count(`${at}.${key}`, entries[key]);
		load[part] = limits;
	}
	return load;
}

/**
 * Reads a budget file. Throws a UsageError that names the file and the key for a file that cannot
 * be read, is not JSON, or holds a key or a value that the format does not have.
 *
 * @param {string} path
 * @returns {Budget}
 */
export function readBudgetFile(path) {
	let text;
	try {
		text = readFileSync(path, 'utf8');
	} catch {
		throw new UsageError(`its budget file ${shownPath(path)} cannot be read`);
	}
	let json;
	try {
		json = JSON.parse(text);
	} catch (error) {
		throw new UsageError(
			`its budget file ${shownPath(path)} is not JSON (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	return budgetOf(json, path);
}

/**
 * A budget from the parsed JSON of a budget file.
 *
 * @param {unknown} json
 * @param {string} path The file, for messages.
 * @returns {Budget}
 */
export function budgetOf(json, path) {
	const check = checker(path);
	const top = check.object(
		'the file',
		json,
		new Set(['rules', 'classes', 'exceptions', 'start', 'load']),
	);
	const defaults =
		top.rules === undefined
			? {}
			: readRules(check, 'rules', check.object('rules', top.rules, new Set(RULE_KEYS)));
	const classList = top.classes ?? [];
	if (!Array.isArray(classList)) check.fail('classes', 'a list of classes', classList);
	/** @type {Set<string>} */
	const names = new Set();
	const classes = /** @type {unknown[]} */ (classList).map((entry, k) => {
		const where = `classes[${k}]`;
		const own = check.object(
			where,
			entry,
			new Set(['name', 'models', 'materials', 'load', ...RULE_KEYS]),
		);
		const name = check.text(`${where}.name`, own.name);
		if (names.has(name))
			throw new UsageError(
				`its budget file ${shownPath(path)}: two classes are named "${name}"; give each its own name`,
			);
		names.add(name);
		const materialList = own.materials ?? [];
		if (!Array.isArray(materialList))
			check.fail(`${where}.materials`, 'a list of material entries', materialList);
		/** @type {BudgetClass} */
		const budgetClass = {
			name,
			matches: globsMatch(check.globs(`${where}.models`, own.models)),
			rules: { ...defaults, ...readRules(check, where, own) },
			materials: /** @type {unknown[]} */ (materialList).map((material, m) => {
				const at = `${where}.materials[${m}]`;
				const fields = check.object(at, material, new Set(['names', ...MATERIAL_RULES]));
				return {
					matches: globsMatch(check.globs(`${at}.names`, fields.names), true),
					rules: readRules(check, at, fields),
				};
			}),
			load: readLoad(check, `${where}.load`, own.load),
		};
		return budgetClass;
	});
	const exceptionList = top.exceptions ?? [];
	if (!Array.isArray(exceptionList))
		check.fail('exceptions', 'a list of exceptions', exceptionList);
	const exceptions = /** @type {unknown[]} */ (exceptionList).map((entry, k) => {
		const where = `exceptions[${k}]`;
		const fields = check.object(where, entry, new Set(['rule', 'models', 'images', 'reason']));
		const rule = fields.rule;
		if (!IMAGE_RULES.includes(/** @type {ImageRule} */ (rule)))
			check.fail(
				`${where}.rule`,
				`one of the rules that images meet one by one, ${IMAGE_RULES.join(', ')}; raise a class's ${CLASS_RULES.join(', ')} instead`,
				rule,
			);
		return {
			rule: /** @type {ImageRule} */ (rule),
			models: globsMatch(check.globs(`${where}.models`, fields.models)),
			images:
				fields.images === undefined
					? () => true
					: globsMatch(check.globs(`${where}.images`, fields.images)),
			reason: check.text(`${where}.reason`, fields.reason),
		};
	});
	const start = top.start === undefined ? undefined : readStartBudget(check, top.start);
	return {
		path,
		classes,
		rules: defaults,
		exceptions,
		start,
		load: readLoad(check, 'load', top.load, true),
	};
}

/**
 * The first class whose globs match a path, or undefined when none does.
 *
 * @param {Budget} budget
 * @param {string} path The path of a model or a loose file from the folder that paths start from,
 *   with `/` between folders.
 */
export const classOf = (budget, path) =>
	budget.classes.find((budgetClass) => budgetClass.matches(path));

/**
 * The limit of a role from a `maxSize` setting, or undefined when it sets none for the role.
 *
 * @param {Rules['maxSize']} maxSize
 * @param {string} role
 */
function sizeFor(maxSize, role) {
	if (maxSize === undefined || typeof maxSize === 'number') return maxSize;
	return maxSize[role] ?? maxSize.default;
}

/**
 * The largest side that an image may have: the largest limit among the uses that read it. A use
 * takes its limit from the first of the class's material entries that names its material and
 * gives a limit for its role, by name or by `default`, or else from the class. An image that
 * nothing reads takes the class's default. Undefined when no limit applies.
 *
 * @param {Rules} rules The class's limits.
 * @param {readonly MaterialRules[]} materials The class's material entries.
 * @param {readonly { role: string, material: string | null }[]} uses What reads the image: a
 *   material's slot, or a use of no material, such as a light map that the file lists.
 */
export function maxSizeOf(rules, materials, uses) {
	if (uses.length === 0) return sizeFor(rules.maxSize, 'default');
	let most;
	for (const { role, material } of uses) {
		const entry =
			material === null
				? undefined
				: materials.find(
						(candidate) =>
							candidate.matches(material) && sizeFor(candidate.rules.maxSize, role) !== undefined,
					);
		const side = sizeFor(entry ? entry.rules.maxSize : rules.maxSize, role);
		if (side === undefined) return undefined;
		most = Math.max(most ?? 0, side);
	}
	return most;
}

/**
 * The largest black share that a base color map may hold: the largest among the materials that
 * read it as base color, each from the first of the class's material entries that names it, or
 * else from the class. Undefined when no limit applies.
 *
 * @param {Rules} rules
 * @param {readonly MaterialRules[]} materials
 * @param {readonly string[]} readers The materials that read the image as base color.
 */
export function maxBlackShareOf(rules, materials, readers) {
	let most;
	for (const material of readers) {
		const entry = materials.find(
			(candidate) => candidate.rules.maxBlackShare !== undefined && candidate.matches(material),
		);
		const share = entry ? entry.rules.maxBlackShare : rules.maxBlackShare;
		if (share === undefined) return undefined;
		most = Math.max(most ?? 0, share);
	}
	return most;
}

/**
 * The exception that waives a rule for an image of a model, or undefined.
 *
 * @param {Budget} budget
 * @param {ImageRule} rule
 * @param {string} model The model's path, as classes match it.
 * @param {string} image The image's name.
 */
export const exceptionFor = (budget, rule, model, image) =>
	budget.exceptions.find(
		(exception) => exception.rule === rule && exception.models(model) && exception.images(image),
	);
