package dev.null3d.nativehost.live;

import dev.null3d.nativehost.ShaderStore;
import java.util.Locale;
import java.util.Set;

/**
 * Chooses the shader store of a live app start. The live app keeps the store on for a plain hand
 * launch, and every test start runs with it off unless the start option {@code shader_store} names
 * another setting. Any extra other than that option marks a test start, whatever other test options
 * the start carries.
 */
final class StoreChoice {
    /** The start option that names the store's setting. */
    static final String EXTRA = "shader_store";

    private StoreChoice() {}

    static ShaderStore choose(String store, Set<String> extras) {
        if (store != null) return ShaderStore.valueOf(store.toUpperCase(Locale.ROOT));
        for (String key : extras) {
            if (!EXTRA.equals(key)) return ShaderStore.OFF;
        }
        return ShaderStore.ON;
    }
}
