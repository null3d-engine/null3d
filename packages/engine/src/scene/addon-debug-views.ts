// The debug views that add-ons add through their feature descriptions. `debug.view` and the
// `?view` switch set one by name, and the add-on that registered it hears when it becomes active
// and when another view replaces it. The registry lives on the thread's global object, under a
// registered symbol, so every copy of this module in the thread shares it, as the namespace table
// does. An add-on registers a view as its feature is added, and may register it after the page has
// asked for it: the registry keeps the requested name and tells the new view to start.

/**
 * A debug view that an add-on adds, as its feature description declares it.
 *
 * @category api/features
 */
export interface AddonDebugView {
	/** The name that `debug.view` and `?view=` take. */
	readonly name: string;
	/**
	 * Called with `true` when this view becomes the active one, and with `false` when another view
	 * replaces it or the engine stops.
	 */
	readonly set: (active: boolean) => void;
}

/** The thread's registry: the views by name, in the order that they registered, and the name asked for last. */
interface DebugViews {
	readonly views: Map<string, AddonDebugView[]>;
	active: string | undefined;
}

/** The thread's global object, which holds the registry that every copy of this module shares. */
type Thread = { [key: symbol]: DebugViews | undefined };

/** The registry of this thread. The module holds no top-level work, so a release build drops it. */
function registry(): DebugViews {
	const thread = globalThis as Thread;
	const key = Symbol.for('null3d.addonDebugViews');
	const held = thread[key];
	if (held !== undefined) return held;
	const created: DebugViews = { views: new Map(), active: undefined };
	thread[key] = created;
	return created;
}

/** The view of `name` that stands on top of its list, or undefined when none does. */
function topView(held: DebugViews, name: string): AddonDebugView | undefined {
	const list = held.views.get(name);
	return list?.[list.length - 1];
}

/**
 * Registers a view for as long as its feature lives. A view that the page asked for before it was
 * registered starts at once. A later view of the same name sits above the earlier ones and takes
 * over while it lives.
 */
export function registerAddonDebugView(view: AddonDebugView): void {
	const held = registry();
	const list = held.views.get(view.name) ?? [];
	const previous = topView(held, view.name);
	const at = list.indexOf(view);
	if (at >= 0) list.splice(at, 1);
	list.push(view);
	held.views.set(view.name, list);
	if (held.active === view.name) {
		if (previous !== undefined && previous !== view) previous.set(false);
		view.set(true);
	}
}

/**
 * Stops a view, tells it that it is no longer active, and forgets it. Given the view, it restores
 * the view of the same name below it, and leaves the name while a later view holds it. Without a
 * view, every view of the name goes.
 */
export function unregisterAddonDebugView(name: string, view?: AddonDebugView): void {
	const held = registry();
	const list = held.views.get(name);
	if (list === undefined) return;
	const active = held.active === name;
	if (view === undefined) {
		if (active) for (const one of list) one.set(false);
		held.views.delete(name);
		if (active) held.active = undefined;
		return;
	}
	const at = list.lastIndexOf(view);
	if (at < 0) return;
	const wasTop = at === list.length - 1;
	if (wasTop && active) view.set(false);
	list.splice(at, 1);
	if (list.length === 0) {
		held.views.delete(name);
		if (active) held.active = undefined;
		return;
	}
	if (wasTop && active) list[list.length - 1]?.set(true);
}

/**
 * Makes `name` the active view, or clears the active view with `undefined`. Returns true when a
 * registered view took it, and false for a name that no view has registered yet, which the
 * registry keeps so that a view that registers it later starts.
 */
export function activateAddonDebugView(name: string | undefined): boolean {
	const held = registry();
	if (held.active === name) return name === undefined || held.views.has(name);
	const previous = held.active;
	held.active = name;
	if (previous !== undefined) topView(held, previous)?.set(false);
	if (name === undefined) return true;
	const view = topView(held, name);
	view?.set(true);
	return view !== undefined;
}

/** True when an add-on has registered a view with `name`. */
export function hasAddonDebugView(name: string): boolean {
	return (registry().views.get(name)?.length ?? 0) > 0;
}
