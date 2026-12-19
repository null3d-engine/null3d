// The engine version and the checks that an add-on runs against it, as an entry point of their
// own. The main entry loads page code and the shader feature table, which an add-on that only
// builds data, such as @null3d/geometry, does not need, so this entry loads no page code and no
// shader module, and works in plain Node and Bun as well as in a page.
export {
	checkAddonVersion,
	checkPluginInterface,
	PLUGIN_INTERFACE_VERSION,
	type PluginInterfaceRange,
	VERSION,
} from './shared/version';
