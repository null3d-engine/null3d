// The skyway stop's strip of threads: how busy each of the engine's threads is, measured now on
// the visitor's own device. The traffic stage reads the engine's frame figures and posts each
// thread's busy time per frame a few times a second; the strip keeps the last ten seconds of them,
// one row per thread, the newest at the right. A bar's height is its share of the frame. The
// page's own thread is not an engine thread, so its row gives what the browser reports of it: the
// tasks that held it for 50 ms or more.
import type { MainThreadWindow } from '@null3d/engine/stats';
import { smooth } from '../lib/util.ts';
import { STOP } from '../scene/stops.ts';
import type { Overlay, OverlayFactory } from './overlay.ts';

/** How many samples each row keeps: ten seconds of them at the sketch's rate. */
const HISTORY = 40;
const SECONDS = 10;
/** The job workers that get a row of their own; the rest share one. */
const OWN_ROWS = 4;
const SKETCH = '#7c6bff';
const JOBS = ['#33d9ff', '#ffa020', '#5cff7a', '#ff48d8', '#9fb4ff'];

interface Row {
	label: string;
	/** A colour for the bars, or null for the page's text colour. */
	color: string | null;
	/** The engine's threads that the row adds up, by their index in its list. */
	threads: number[];
	value: HTMLElement;
}

export const createThreadStrip: OverlayFactory = (env): Overlay => {
	const el = document.createElement('div');
	el.className = 'thread-strip';
	el.setAttribute('aria-hidden', 'true');
	el.innerHTML = '<p class="thread-note"></p><div class="thread-grid"><canvas></canvas></div>';
	env.stage.append(el);
	const note = el.querySelector<HTMLElement>('.thread-note')!;
	const grid = el.querySelector<HTMLElement>('.thread-grid')!;
	const canvas = grid.querySelector('canvas')!;
	const g = canvas.getContext('2d')!;

	let rows: Row[] = [];
	/** Each row's share of the frame per sample, a ring of `HISTORY` per row. */
	let history = new Float32Array(0);
	let head = 0;
	let samples = 0;
	let shown = -1;
	let dirty = false;
	let threaded = true;

	// The page's own thread: the long tasks of the last ten seconds, a count per sample.
	let watch: MainThreadWindow | null = null;
	let watching = false;
	const longTasks = new Float32Array(HISTORY);
	const longest = new Float32Array(HISTORY);
	const pageValue = document.createElement('span');
	pageValue.className = 'thread-page-value';

	function addRow(label: string, color: string | null, threads: number[]) {
		const r = rows.length + 1;
		const labelEl = document.createElement('span');
		labelEl.className = 'thread-label';
		labelEl.textContent = label;
		labelEl.style.gridRow = String(r);
		labelEl.style.setProperty('--dot', color ?? 'currentColor');
		const value = document.createElement('span');
		value.className = 'thread-value';
		value.style.gridRow = String(r);
		grid.append(labelEl, value);
		rows.push({ label, color, threads, value });
	}

	/** Builds the rows from the engine's thread names: the sketch, its job workers, the drawing, the page. */
	function setNames(names: readonly string[]) {
		for (const node of grid.querySelectorAll('.thread-label, .thread-value, .thread-page')) node.remove();
		rows = [];
		const find = (name: string) => names.indexOf(name);
		const jobs = names.map((name, i) => [name, i] as const).filter(([name]) => /^job-\d+$/.test(name));
		if (find('sketch-worker') >= 0) addRow('Sketch worker', SKETCH, [find('sketch-worker')]);
		jobs.slice(0, OWN_ROWS).forEach(([, i], n) => addRow(`Job worker ${n + 1}`, JOBS[n], [i]));
		if (jobs.length > OWN_ROWS)
			addRow(`Job workers ${OWN_ROWS + 1}–${jobs.length}`, JOBS[OWN_ROWS], jobs.slice(OWN_ROWS).map(([, i]) => i));
		if (find('render-worker') >= 0) addRow('Render worker', null, [find('render-worker')]);
		// Any other engine thread, such as the page's own in the single-threaded build.
		names.forEach((name, i) => {
			if (name !== 'sketch-worker' && name !== 'render-worker' && !/^job-\d+$/.test(name)) addRow(name === 'main' ? 'Engine, on the page' : name, null, [i]);
		});
		const pageLabel = document.createElement('span');
		pageLabel.className = 'thread-label thread-page';
		pageLabel.textContent = 'Page';
		pageLabel.style.gridRow = String(rows.length + 1);
		pageLabel.style.setProperty('--dot', 'currentColor');
		pageValue.style.gridRow = String(rows.length + 1);
		grid.append(pageLabel, pageValue);
		grid.style.setProperty('--rows', String(rows.length + 1));
		history = new Float32Array(rows.length * HISTORY);
		head = 0;
		samples = 0;
		threaded = env.engine()?.capabilities.threaded ?? names.length > 1;
	}

	function addSample(figures: Float32Array) {
		const fps = figures[0];
		note.textContent = threaded
			? `Measured now on this device at ${Math.round(fps)} fps: busy time per frame`
			: `Here null3D runs on the page’s one thread, with no worker threads, at ${Math.round(fps)} fps`;
		const frameMs = fps > 0 ? 1000 / fps : 1000 / 60;
		const count = figures[1];
		for (let r = 0; r < rows.length; r++) {
			let ms = 0;
			for (const t of rows[r].threads) if (t < count) ms += figures[2 + t];
			history[r * HISTORY + head] = Math.min(1, ms / frameMs);
			rows[r].value.textContent = `${ms.toFixed(ms < 1 ? 2 : 1)} ms`;
		}
		const page = watch?.take() ?? null;
		longTasks[head] = page?.longTasks ?? 0;
		longest[head] = page?.longestTaskMs ?? 0;
		head = (head + 1) % HISTORY;
		samples = Math.min(HISTORY, samples + 1);
		pageValue.textContent = pageText(page !== null);
		dirty = true;
	}

	/** What the browser reports of the page's thread over the last ten seconds. */
	function pageText(reported: boolean) {
		if (!reported) return 'This browser does not report it';
		let tasks = 0;
		let worst = 0;
		for (let i = 0; i < HISTORY; i++) {
			tasks += longTasks[i];
			worst = Math.max(worst, longest[i]);
		}
		if (tasks === 0) return `No task of 50 ms or more in ${SECONDS} s`;
		return `${tasks} task${tasks === 1 ? '' : 's'} of 50 ms or more in ${SECONDS} s, longest ${Math.round(worst)} ms`;
	}

	function draw() {
		dirty = false;
		const dpr = Math.min(devicePixelRatio || 1, 2);
		const cw = canvas.clientWidth;
		const ch = canvas.clientHeight;
		if (!cw || !ch || !rows.length) return;
		if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
			canvas.width = Math.round(cw * dpr);
			canvas.height = Math.round(ch * dpr);
		}
		const fg = getComputedStyle(el).color;
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, cw, ch);
		// The canvas spans the page's row too, which has no bars.
		const rh = ch / (rows.length + 1);
		const step = cw / HISTORY;
		const bw = Math.max(1, step - 1.5);
		for (let r = 0; r < rows.length; r++) {
			const row = rows[r];
			const base = (r + 1) * rh - 2;
			const tall = rh - 4;
			// A faint floor under each row: the whole frame's height.
			g.globalAlpha = 0.12;
			g.fillStyle = fg;
			g.fillRect(0, base - tall, cw, tall);
			g.globalAlpha = row.color ? 1 : 0.7;
			g.fillStyle = row.color ?? fg;
			for (let s = 0; s < samples; s++) {
				const share = history[r * HISTORY + ((head - 1 - s + HISTORY) % HISTORY)];
				const h = Math.max(share > 0 ? 1 : 0, share * tall);
				g.fillRect(cw - (s + 1) * step, base - h, bw, h);
			}
		}
		g.globalAlpha = 1;
	}

	return {
		update(presence) {
			const k = smooth(0.4, 0.85, presence[STOP.skyway]);
			if (Math.abs(k - shown) > 0.002) {
				shown = k;
				el.style.setProperty('--threads', k.toFixed(3));
			}
			if (k > 0.01 && !watching) {
				watching = true;
				void import('@null3d/engine/stats').then((stats) => (watch = new stats.MainThreadWindow()));
			}
			if (dirty && k > 0.01) draw();
		},
		message(type, data) {
			if (type === 'threads:names') setNames(data as string[]);
			else if (type === 'threads' && rows.length) addSample(data as Float32Array);
		},
	};
};
