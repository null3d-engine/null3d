//! The engine's own mesh templates, the standard and basic materials with and without their maps,
//! draw the camera's depth prepass of a masked or fading pair with the mask entry of the build that
//! shades the pair, on both GPU paths. The entry keeps a fragment only where the mask and the level
//! fade's dither keep every sample of it, and it returns in one place, because Metal declares a
//! fragment's result once for each return that it finds. On WebGL2 the mask program's vertex shader
//! is the shading program's own text, since only the same vertex shader gives the same depth there.

mod subset;

use null3d_gpu::drawlist::permutation;

/// The words that the mask's test and the vertex stage read: the plain mask, alpha to coverage,
/// the alpha hash, a vertex color, a row's color, a fading level of detail, leaf cards and a skin,
/// and a level that fades without a mask. Leaf cards build only with the mask.
const CUT_WORDS: [u32; 10] = [
    permutation::ALPHA_MASK,
    permutation::ALPHA_MASK | permutation::ALPHA_COVERAGE,
    permutation::ALPHA_MASK | permutation::ALPHA_HASH,
    permutation::ALPHA_MASK | permutation::VERTEX_COLOR,
    permutation::ALPHA_MASK | permutation::ROW_VALUES | permutation::ALPHA_COVERAGE,
    permutation::ALPHA_MASK | permutation::LOD_FADE,
    permutation::ALPHA_MASK | permutation::CARDS | permutation::LOD_FADE,
    permutation::ALPHA_MASK | permutation::SKIN,
    permutation::LOD_FADE,
    permutation::LOD_FADE | permutation::ROW_VALUES | permutation::VERTEX_COLOR,
];

/// The standard material's masked words with relief: a displacement alone, and a displacement
/// with parallax and the mesh's tangents, which shift where the maps, the base color's alpha among
/// them, are read.
const RELIEF_WORDS: [u32; 2] = [
    permutation::ALPHA_MASK | permutation::DISPLACEMENT,
    permutation::ALPHA_MASK
        | permutation::DISPLACEMENT
        | permutation::PARALLAX
        | permutation::VERTEX_TANGENT,
];

/// The body of the function named `name` in a WGSL module, up to its closing brace.
fn function_body<'a>(wgsl: &'a str, name: &str) -> &'a str {
    let body = wgsl
        .split(&format!("fn {name}("))
        .nth(1)
        .unwrap_or_else(|| panic!("the module has no {name}"));
    &body[..body.find("\n}\n").expect("the function's end")]
}

#[test]
fn the_mask_entry_of_a_cutting_build_drops_what_the_shading_drops() {
    let entries = ["lit", "standard_maps", "unlit", "unlit_map"];
    let mut inputs = subset::repository_subset(&entries);
    inputs.only = CUT_WORDS.iter().chain(&RELIEF_WORDS).copied().collect();
    let output = null3d_shaders::build(&inputs).expect("the cutting builds build");
    for entry in entries {
        let variants = &output.shaders[entry];
        let wanted: Vec<u32> = if entry == "standard_maps" {
            CUT_WORDS.iter().chain(&RELIEF_WORDS).copied().collect()
        } else {
            CUT_WORDS.to_vec()
        };
        for word in &wanted {
            let made = |glsl: bool| {
                variants
                    .values()
                    .any(|v| v.permutation == *word && v.glsl.is_some() == glsl)
            };
            assert!(made(false), "{entry} has no WebGPU build for {word:#x}");
            assert!(made(true), "{entry} has no WebGL2 build for {word:#x}");
        }
        for (name, variant) in variants {
            if !wanted.contains(&variant.permutation) {
                continue;
            }
            let relief = variant.permutation & permutation::PARALLAX != 0;
            if let Some(wgsl) = &variant.wgsl {
                assert!(wgsl.pipelines.contains_key("mask"), "{entry} {name}");
                let source = &*wgsl.source;
                let fragment = function_body(source, "fs_mask");
                // A fragment makes one return: Metal declares its result once for each return.
                assert_eq!(
                    fragment.matches("return ").count(),
                    1,
                    "{entry} {name}: {fragment}"
                );
                // The entry drops fragments, itself or through the cut and the drop command that
                // the shading shares.
                let drops = |body: &str| {
                    body.contains("discard")
                        || body.contains("drop_where(")
                            && function_body(source, "drop_where").contains("discard")
                };
                let cuts = drops(fragment) || drops(function_body(source, "cut_out_share"));
                assert!(cuts, "{entry} {name}: {fragment}");
            }
            if let Some(programs) = &variant.glsl {
                let main = &programs["main"];
                let mask = programs.get("mask").expect("a WebGL2 mask program");
                assert_eq!(
                    mask.vertex.source, main.vertex.source,
                    "{entry} {name}: the mask program's vertex shader differs from the shading's"
                );
                assert!(
                    mask.fragment.source.contains("discard"),
                    "{entry} {name}: {}",
                    mask.fragment.source
                );
                if relief {
                    assert!(
                        mask.fragment.source.contains("parallax"),
                        "{entry} {name}: the mask program does not shift the maps by the relief"
                    );
                }
            }
        }
    }
}
