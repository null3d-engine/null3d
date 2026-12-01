// The demo pop-up. A demo card opens its demo over the whole page, with the info panel folded at
// the top left and a close button at the top right. A comparison card opens the recording of both
// engines, with the visitor's kind of device first, and under it a button that runs the comparison
// on the visitor's own machine in a new tab. Close, Escape and Back all shut it.
//
// The mockup cannot run the demos: null3D needs cross-origin isolation, which this host does not
// give. So the stage shows the demo's own frame from null3D's image tests, and the button opens the
// comparison's code.
import { COMPARISONS, type ComparisonEntry, DEMOS, type DemoEntry } from './demo-data.ts';
import { esc } from './util.ts';

// What the pop-up shows: a list entry with its name and picture.
interface ShownDemo extends DemoEntry {
	kind: 'demo';
	name: string;
	src: string;
}

interface ShownComparison extends ComparisonEntry {
	kind: 'compare';
	name: string;
	src: string;
}

interface DemoModalOptions {
	onClose(): void;
}

// The generated lists, looked up by any name. A name may have no entry.
const DEMO_BY_NAME: Readonly<Record<string, DemoEntry | undefined>> = DEMOS;
const COMPARISON_BY_NAME: Readonly<Record<string, ComparisonEntry | undefined>> = COMPARISONS;

const REPO = 'https://github.com/null3d-engine/null3d/tree/main/';
const ICONS = {
	close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
	info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
	chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
	code: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5M15 7l5 5-5 5"/></svg>',
	play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
	out: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>',
};
const DEVICES = [
	{ id: 'desktop', label: 'Mac' },
	{ id: 'tablet', label: 'iPad' },
	{ id: 'phone', label: 'Phone' },
];

// The visitor's kind of device, so its recording comes first.
function deviceKind() {
	const coarse = matchMedia('(pointer: coarse)').matches;
	if (!coarse) return 'desktop';
	return Math.min(screen.width, screen.height) >= 600 ? 'tablet' : 'phone';
}

function demoMarkup(d: ShownDemo) {
	return `
		<div class="demo-stage"><img src="${esc(d.src)}" alt="${esc(`${d.title}: ${d.scene}`)}"></div>
		<div class="demo-info">
			<button type="button" class="demo-info-toggle" aria-expanded="false" aria-controls="demo-info-body">
				${ICONS.info}<span id="demo-modal-title">${esc(d.title)}</span>${ICONS.chevron}
			</button>
			<div class="demo-info-body" id="demo-info-body" hidden>
				<p class="demo-info-scene">${esc(d.scene)}</p>
				<p>${esc(d.summary)}</p>
				<dl class="demo-stats" aria-label="Live figures from the running demo">
					<div><dt>Triangles</dt><dd>–</dd></div>
					<div><dt>Draw calls</dt><dd>–</dd></div>
					<div><dt>Frame</dt><dd>–</dd></div>
				</dl>
				<a class="btn" href="${REPO}${esc(d.code)}" target="_blank" rel="noopener">${ICONS.code}View code</a>
			</div>
		</div>`;
}

function compareMarkup(c: ShownComparison) {
	const first = deviceKind();
	const order = [...DEVICES].sort((a, b) => (a.id === first ? -1 : b.id === first ? 1 : 0));
	return `
		<div class="compare-sheet">
			<p class="eyebrow">null3D against three.js</p>
			<h2 id="demo-modal-title">${esc(c.title)}</h2>
			<div class="compare-devices" role="tablist" aria-label="Recorded on">
				${order
					.map(
						(d, i) =>
							`<button type="button" role="tab" data-device="${d.id}" aria-selected="${i === 0}">${d.label}</button>`,
					)
					.join('')}
			</div>
			<div class="compare-video">
				<img src="${esc(c.src)}" alt="">
				<button type="button" class="compare-play" aria-label="Play the recording">${ICONS.play}</button>
				<span class="compare-video-note" hidden>On the live site the recording plays here, from YouTube.</span>
			</div>
			<p class="compare-summary">${esc(c.summary)}</p>
			<a class="btn btn-primary compare-run" href="${REPO}${esc(c.code)}" target="_blank" rel="noopener">Run the comparison on your machine${ICONS.out}</a>
		</div>`;
}

// The pop-up is driven by the address: /#demos/<name> opens it over the demos page (see
// router.ts), and closing it goes back to /#demos. A demo link in a docs page opens it over that
// page instead. onClose is the router's way back.
export function mountDemoModal({ onClose }: DemoModalOptions) {
	let found = document.querySelector<HTMLElement>('.demo-modal');
	if (!found) {
		found = document.createElement('div');
		found.className = 'demo-modal';
		found.setAttribute('role', 'dialog');
		found.setAttribute('aria-modal', 'true');
		found.setAttribute('aria-labelledby', 'demo-modal-title');
		found.hidden = true;
		found.innerHTML = `<div class="demo-modal-body"></div><button type="button" class="demo-close" aria-label="Close">${ICONS.close}</button>`;
		document.body.append(found);
	}
	const modal = found;
	const body = modal.querySelector<HTMLElement>('.demo-modal-body')!;
	const closeBtn = modal.querySelector<HTMLElement>('.demo-close')!;
	let opener: HTMLElement | null = null;

	// The entry for a name: a demo, or a comparison as compare-<name>.
	function entryFor(name: string): ShownDemo | ShownComparison | null {
		const cmp = name.startsWith('compare-') ? name.slice(8) : null;
		if (cmp && COMPARISON_BY_NAME[cmp]) return { kind: 'compare', name: cmp, ...COMPARISON_BY_NAME[cmp], src: `/assets/demos/compare-${cmp}.jpg` };
		if (DEMO_BY_NAME[name]) return { kind: 'demo', name, ...DEMO_BY_NAME[name], src: `/assets/demos/${name}.jpg` };
		return null;
	}

	// Focus returns to the link that opened the demo: the one given, or its card in the gallery.
	function open(name: string, from?: HTMLElement) {
		const entry = entryFor(name);
		if (!entry) return false;
		opener = from ?? document.querySelector<HTMLElement>(`.demo-card[href="/#demos/${name}"]`);
		modal.dataset.kind = entry.kind;
		body.innerHTML = entry.kind === 'compare' ? compareMarkup(entry) : demoMarkup(entry);
		modal.hidden = false;
		document.documentElement.classList.add('modal-open');
		closeBtn.focus({ preventScroll: true });
		return true;
	}
	function shut() {
		if (modal.hidden) return;
		modal.hidden = true;
		body.innerHTML = '';
		document.documentElement.classList.remove('modal-open');
		opener?.focus({ preventScroll: true });
		opener = null;
	}

	modal.addEventListener('click', (e) => {
		const el = e.target as Element;
		if (el.closest('.demo-close')) return onClose();
		const toggle = el.closest('.demo-info-toggle');
		if (toggle) {
			const on = toggle.getAttribute('aria-expanded') !== 'true';
			toggle.setAttribute('aria-expanded', String(on));
			modal.querySelector<HTMLElement>('.demo-info-body')!.hidden = !on;
			return;
		}
		const tab = el.closest('[data-device]');
		if (tab) {
			for (const t of modal.querySelectorAll('[data-device]')) t.setAttribute('aria-selected', String(t === tab));
			return;
		}
		if (el.closest('.compare-play')) modal.querySelector<HTMLElement>('.compare-video-note')!.hidden = false;
	});

	modal.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			onClose();
			return;
		}
		if (e.key !== 'Tab') return;
		// Keep keyboard focus inside the pop-up.
		const items = [...modal.querySelectorAll<HTMLElement>('button, a[href]')].filter((el) => el.offsetParent !== null);
		if (!items.length) return;
		const first = items[0];
		const last = items[items.length - 1];
		if (e.shiftKey && document.activeElement === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && document.activeElement === last) {
			e.preventDefault();
			first.focus();
		}
	});

	return {
		open,
		shut,
		has: (name: string) => !!entryFor(name),
		get isOpen() {
			return !modal.hidden;
		},
	};
}
