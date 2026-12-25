// The simple screen of a game's calibration: a card over the lower edge of the canvas, with one line
// of text and a bar, while the scene that the calibration draws stays in view. The module loads only
// for a start that calibrates without a screen of the game's own.

import { createElement, documentBody } from '../host/services/dom';

/** The calibration's card, from the first report until it is removed. */
export class CalibrationScreen {
	private readonly card = createElement('div');
	private readonly bar = createElement('div');

	constructor(private readonly canvas: HTMLCanvasElement) {
		const { card, bar } = this;
		card.setAttribute('role', 'progressbar');
		card.setAttribute('aria-label', 'Setting the graphics quality');
		card.setAttribute('aria-valuemin', '0');
		card.setAttribute('aria-valuemax', '100');
		card.textContent =
			'Setting the graphics quality for this device. This normally runs only once.';
		Object.assign(card.style, {
			position: 'fixed',
			transform: 'translate(-50%, -100%)',
			zIndex: '2147483647',
			boxSizing: 'border-box',
			padding: '14px 18px',
			borderRadius: '10px',
			background: 'rgba(20, 24, 30, 0.88)',
			color: '#e6e8eb',
			font: '15px/1.4 system-ui, sans-serif',
			textAlign: 'center',
			pointerEvents: 'none',
		});
		const track = createElement('div');
		Object.assign(track.style, {
			height: '4px',
			marginTop: '12px',
			borderRadius: '2px',
			background: 'rgba(255, 255, 255, 0.2)',
			overflow: 'hidden',
		});
		Object.assign(bar.style, { height: '100%', width: '0', background: '#e6e8eb' });
		track.append(bar);
		card.append(track);
		this.place();
		documentBody()?.append(card);
	}

	/** Shows the share of the calibration that is done, from 0 to 1. */
	show(share: number): void {
		const percent = Math.round(share * 100);
		this.bar.style.width = `${percent}%`;
		this.card.setAttribute('aria-valuenow', String(percent));
		this.place();
	}

	/** Takes the card away. */
	remove(): void {
		this.card.remove();
	}

	/** Keeps the card over the canvas's lower edge, which a turn of the device moves. */
	private place(): void {
		const { left, width, bottom } = this.canvas.getBoundingClientRect();
		Object.assign(this.card.style, {
			left: `${left + width / 2}px`,
			top: `${bottom - 24}px`,
			width: `${Math.min(420, Math.max(0, width - 32))}px`,
		});
	}
}
