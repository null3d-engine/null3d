//! The engine's own mesh templates, the standard and basic materials with and without their maps,
//! build the camera's depth prepass fragment of a masked or fading pair on WebGPU: it keeps a
//! fragment only where the mask and the level fade's dither keep every sample of it, and it returns
//! in one place, because Metal declares a fragment's result once for each return that it finds.

mod subset;

use null3d_gpu::drawlist::permutation;

#[test]
fn the_cutout_engine_prepass_builds_keep_a_whole_fragment_and_make_one_return() {
    let mask = permutation::ALPHA_MASK | permutation::PREPASS;
    // The plain mask, alpha to coverage, the alpha hash, a vertex color, a row's color, a fading
    // level of detail, leaf cards and a skin: the bits that the mask's test and the vertex stage
    // read. Then a level that fades without a mask.
    let words = [
        mask,
        mask | permutation::ALPHA_COVERAGE,
        mask | permutation::ALPHA_HASH,
        mask | permutation::VERTEX_COLOR,
        mask | permutation::ROW_VALUES | permutation::ALPHA_COVERAGE,
        mask | permutation::LOD_FADE,
        mask | permutation::CARDS | permutation::LOD_FADE,
        mask | permutation::SKIN,
        permutation::LOD_FADE | permutation::PREPASS,
        permutation::LOD_FADE | permutation::CARDS | permutation::ROW_VALUES | permutation::PREPASS,
    ];
    let entries = ["lit", "standard_maps", "unlit", "unlit_map"];
    let mut inputs = subset::repository_subset(&entries);
    inputs.only = words.iter().copied().collect();
    let output = null3d_shaders::build(&inputs).expect("the masked prepass builds");
    for entry in entries {
        let variants = &output.shaders[entry];
        let made: Vec<u32> = variants
            .values()
            .map(|variant| variant.permutation)
            .collect();
        for word in words {
            assert!(
                made.contains(&word),
                "{entry} has no build for {word:#x}: {made:#x?}"
            );
        }
        for (name, variant) in variants {
            let wgsl = &variant.wgsl.as_ref().expect("a WebGPU build").source;
            // The fragment drops what the build that shades the pair drops.
            assert!(wgsl.contains("discard"), "{entry} {name}: {wgsl}");
            // A fragment makes one return: Metal declares its result once for each return.
            let fragment = wgsl.split("fn fs(").nth(1).expect("the fragment");
            let fragment = &fragment[..fragment.find("\n}\n").expect("the fragment's end")];
            assert_eq!(
                fragment.matches("return ").count(),
                1,
                "{entry} {name}: {wgsl}"
            );
        }
    }
}
