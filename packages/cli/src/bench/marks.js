// The engine's readiness marks as a timing tool reads them: at each step of a start, the engine
// writes the step's time on its canvas as a `data-null3d-<step>` attribute, in milliseconds from
// the page's navigation, and the first frame's pipeline count as `data-null3d-pipelines-count`. The
// names are fixed, and a unit test keeps them equal to the engine's own list. The engine's built and
// settled marks come after a start's last marks, when its later loads end, so a start leaves them out.

/** The steps of a start, in the order of a start whose first frame waits for its textures. */
export const START_MARKS = /** @type {const} */ ([
	'engine-start',
	'core-ready',
	'setup-start',
	'decode-done',
	'setup-end',
	'pipelines-ready',
	'upload-done',
	'textures-resident',
	'first-frame',
]);

/** @typedef {(typeof START_MARKS)[number]} StartMark */

/** The marks that end a start: once both are on the canvas, every mark the start reaches is too. */
export const LAST_MARKS = /** @type {const} */ (['first-frame', 'textures-resident']);

/** The canvas attribute of a mark. */
export const markAttribute = (/** @type {string} */ name) => `data-null3d-${name}`;

/** The canvas attribute that holds the first frame's pipeline count. */
export const PIPELINES_COUNT_ATTRIBUTE = 'data-null3d-pipelines-count';
