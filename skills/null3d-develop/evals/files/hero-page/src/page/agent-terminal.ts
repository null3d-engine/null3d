// The agent stop's terminal: the agent's code types itself out in the card once the stop is on
// screen, then the sky stage runs that same code and the lanterns go up. The code comes from the
// module that the stage runs, between its example markers, so the two never differ. Once the code
// is in, it stays: on a return to the stop, the lanterns are already in the air.
import source from '../scene/lanterns.ts?raw';
import { STOP } from '../scene/stops.ts';
import type { OverlayFactory } from './overlay.ts';

/** The stage that runs the code, by its name. */
const STAGE = 'sky-fx';
/** Characters typed per second. */
const TYPE_RATE = 260;

const CODE = example(source);
const HTML = highlight(CODE);

export const createAgentTerminal: OverlayFactory = (env) => {
	const el = document.querySelector<HTMLElement>('[data-agent-code]');
	let startedAt = -1;
	let shown = -1;
	let typed = false;
	let stageReady = false;
	let sent = false;

	const release = () => {
		if (sent || !typed || !stageReady) return;
		sent = true;
		env.send(STAGE, 'release');
	};

	return {
		update(presence, _u, now) {
			if (!el || typed) return;
			const p = presence[STOP.agents];
			if (startedAt < 0) {
				if (p < 0.6) return;
				startedAt = now;
			} else if (p < 0.08) {
				// A visitor who scrolls past before the code is in sees it type from the start again.
				startedAt = -1;
				shown = -1;
				el.textContent = '';
				return;
			}
			const n = env.reducedMotion() ? CODE.length : Math.min(CODE.length, Math.floor(((now - startedAt) / 1000) * TYPE_RATE));
			if (n === shown) return;
			shown = n;
			if (n >= CODE.length) {
				el.innerHTML = HTML;
				typed = true;
				release();
			} else el.textContent = CODE.slice(0, n);
			// On a phone the box shows a few lines: keep the newest in view.
			const box = el.parentElement;
			if (box) box.scrollTop = box.scrollHeight;
		},
		message(type, data) {
			if (type === 'stage' && data === STAGE) {
				stageReady = true;
				release();
			}
		},
	};
};

/** The lines between the example markers, out one indent, with two spaces for each tab. */
function example(text: string): string {
	const lines = text.split('\n');
	const from = lines.findIndex((l) => l.includes('// example:start'));
	const to = lines.findIndex((l) => l.includes('// example:end'));
	return lines
		.slice(from + 1, to)
		.map((l) => l.replace(/^\t/, '').replace(/\t/g, '  '))
		.join('\n');
}

function escape(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The code as HTML, with keywords, strings, numbers and comments marked for the terminal's colours. */
function highlight(code: string): string {
	return code
		.split('\n')
		.map((line) => {
			const at = line.indexOf('//');
			const body = at >= 0 ? line.slice(0, at) : line;
			const note = at >= 0 ? `<span class="c">${escape(line.slice(at))}</span>` : '';
			return (
				escape(body)
					.replace(/('[^']*')/g, '<span class="s">$1</span>')
					.replace(/\b(const|let|for|return|await|as)\b/g, '<span class="k">$1</span>')
					.replace(/(?<![\w#'])(\d[\d_.]*)/g, '<span class="s">$1</span>') + note
			);
		})
		.join('\n');
}
