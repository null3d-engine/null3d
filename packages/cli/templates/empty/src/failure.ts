// The text that the page shows a player when the scene does not start.

/** Puts a text in place of the page's canvas. */
export function showFailure(): void {
	const text = document.createElement('p');
	text.className = 'failure';
	text.setAttribute('role', 'alert');
	text.textContent =
		'The 3D scene could not start on this device. Update your browser, close other tabs, and load this page again.';
	document.querySelector('canvas')?.replaceWith(text);
}
