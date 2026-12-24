//! Every WebGL2 build of the engine's shaders holds the `WEBGL2` shader def wherever the def
//! changes what the build writes.
//!
//! Shaders and the library modules they import test the def for what differs on WebGL2: rows that
//! count from the bottom, and resources that the GLSL path reads in other places. A variant that
//! writes GLSL without the def builds the WebGPU branch of each such test, which compiles and
//! links but draws wrong on WebGL2, so no other check finds it. This check builds each such
//! variant's GLSL a second time with the def and needs the two builds to match.

mod made_names;

use std::collections::BTreeMap;
use std::path::Path;

use null3d_shaders::{Compiler, Inputs, Manifest, ShaderSource, Target, Variant};

/// The def that marks the WebGL2 builds.
const WEBGL2: &str = "WEBGL2";

/// The GLSL builds of `variant` of `shader`, by build name, with `defs` in place of its own.
fn glsl_builds(
    compiler: &mut Compiler,
    inputs: &Inputs,
    name: &str,
    file: &str,
    pipelines: &BTreeMap<String, null3d_shaders::Pipeline>,
    variant: &Variant,
    defs: Vec<String>,
) -> BTreeMap<String, String> {
    let source = ShaderSource {
        path: file.to_owned(),
        source: inputs.files[file].clone(),
        pipelines: pipelines.clone(),
        variants: BTreeMap::from([(
            name.to_owned(),
            Variant {
                defs,
                permutations: variant.permutations.clone(),
                required: variant.required.clone(),
                targets: vec![Target::Glsl],
            },
        )]),
        modules: Vec::new(),
    };
    let built = compiler
        .compile(&source)
        .unwrap_or_else(|problems| panic!("{file}, variant {name}: {problems}"));
    built
        .into_iter()
        .map(|(build, output)| {
            let programs = output.glsl.expect("a GLSL build");
            let text = programs
                .values()
                .map(|program| {
                    let stages = [&program.vertex.source, &program.fragment.source];
                    for stage in stages {
                        let clashes = made_names::made_name_clashes(stage);
                        assert!(clashes.is_empty(), "{file}, build {build}: {clashes:#?}");
                    }
                    stages.map(|stage| &**stage).join("\n")
                })
                .collect::<Vec<_>>()
                .join("\n");
            (build, text)
        })
        .collect()
}

#[test]
fn every_webgl2_build_holds_the_webgl2_def_where_the_def_changes_it() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let inputs = Inputs::read(&root).expect("the repository's shaders");
    let manifest = Manifest::parse(&inputs.manifest).expect("the repository's manifest");
    let mut compiler = Compiler::new(&inputs.files).expect("the library modules");
    let mut lacking = Vec::new();
    for (shader_name, shader) in &manifest.shaders {
        if shader.custom_effects {
            continue;
        }
        for (name, variant) in &shader.variants {
            if !variant.has(Target::Glsl) || variant.defs.iter().any(|def| def == WEBGL2) {
                continue;
            }
            let own = variant.defs.clone();
            let with = own.iter().cloned().chain([WEBGL2.to_owned()]).collect();
            let plain = glsl_builds(
                &mut compiler,
                &inputs,
                name,
                &shader.file,
                &shader.pipelines,
                variant,
                own,
            );
            let marked = glsl_builds(
                &mut compiler,
                &inputs,
                name,
                &shader.file,
                &shader.pipelines,
                variant,
                with,
            );
            let differing: Vec<&String> = plain
                .iter()
                .filter(|(build, text)| marked.get(*build) != Some(*text))
                .map(|(build, _)| build)
                .collect();
            if !differing.is_empty() {
                lacking.push(format!(
                    "{shader_name}.{name} ({}): builds {differing:?}",
                    shader.file
                ));
            }
        }
    }
    assert!(
        lacking.is_empty(),
        "these variants write GLSL without the {WEBGL2} def, which changes their builds. Add \
         `defs = [\"{WEBGL2}\"]` to each in shaders.toml, and give a variant that writes WGSL as \
         well a GLSL variant of its own:\n{}",
        lacking.join("\n")
    );
}

#[test]
fn no_webgpu_build_holds_the_webgl2_def() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let inputs = Inputs::read(&root).expect("the repository's shaders");
    let manifest = Manifest::parse(&inputs.manifest).expect("the repository's manifest");
    let marked: Vec<String> = manifest
        .shaders
        .iter()
        .flat_map(|(shader_name, shader)| {
            shader
                .variants
                .iter()
                .filter(|(_, variant)| {
                    variant.has(Target::Wgsl) && variant.defs.iter().any(|def| def == WEBGL2)
                })
                .map(move |(name, _)| format!("{shader_name}.{name}"))
        })
        .collect();
    assert!(
        marked.is_empty(),
        "these variants write WGSL with the {WEBGL2} def: {marked:?}"
    );
}
