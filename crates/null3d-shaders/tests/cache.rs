//! The per-entry shader cache: a change to one shader compiles only that shader, a change to a
//! library module compiles only the entries that import it, and a whole build reuses the entries
//! and the parts of entries that shards of the manifest stored.

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use null3d_shaders::{Cache, CacheStats, Inputs, Output, Part, ShardPlan};

/// The repository's `null3d::math` module, which `a` imports.
fn math() -> String {
    fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/wgsl/lib/math.wgsl"))
        .expect("the math library module")
}

/// A fragment shader that imports `null3d::math`, so a change to that module reaches it.
const A: &str = r"#import null3d::math

@fragment
fn fs_main() -> @location(0) vec4f {
    return vec4f(null3d::math::square(0.5));
}
";

/// A fragment shader that imports nothing, so no library change reaches it.
const B: &str = r"@fragment
fn fs_main() -> @location(0) vec4f {
    return vec4f(0.25);
}
";

/// Two entries, `a` and `b`, over the repository's math module.
fn project(a: &str, b: &str) -> Inputs {
    let manifest = r#"[shaders.a]
file = "a.wgsl"
variants.plain = { targets = ["wgsl"] }

[shaders.b]
file = "b.wgsl"
variants.plain = { targets = ["wgsl"] }
"#;
    let mut files = BTreeMap::new();
    files.insert("lib/math.wgsl".to_owned(), math());
    files.insert("a.wgsl".to_owned(), a.to_owned());
    files.insert("b.wgsl".to_owned(), b.to_owned());
    Inputs {
        manifest: manifest.to_owned(),
        files,
        parts: BTreeMap::new(),
        only: Default::default(),
        webgpu_only: false,
    }
}

/// Entry `a` with four builds, which a split by build cuts into parts, and entry `b` with one.
fn project_with_parts() -> Inputs {
    let mut inputs = project(A, B);
    inputs.manifest = r#"[shaders.a]
file = "a.wgsl"
variants.one = { targets = ["wgsl"] }
variants.two = { targets = ["wgsl"] }
variants.three = { targets = ["wgsl"] }
variants.four = { targets = ["wgsl"] }

[shaders.b]
file = "b.wgsl"
variants.plain = { targets = ["wgsl"] }
"#
    .to_owned();
    inputs
}

/// `inputs` with entry `a` narrowed to one part of its builds.
fn with_part(inputs: &Inputs, index: usize, count: usize) -> Inputs {
    let mut inputs = inputs.clone();
    inputs.parts.insert("a".to_owned(), Part { index, count });
    inputs
}

/// The math module with a change that reaches every shader that calls `square`.
fn changed_math() -> String {
    math().replace("return x * x;", "return x * x + 1.0;")
}

/// A scratch folder for the cache, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "null3d-shader-cache-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }

    /// The cache in this scratch folder, under the compiler stamp `test`.
    fn cache(&self) -> Cache {
        Cache::at(&self.0, "test")
    }

    /// One entry's cache file: the name it was built under, then the key of that build.
    fn entry(&self, name: &str) -> PathBuf {
        let prefix = format!("{name}.");
        let mut found: Vec<PathBuf> = fs::read_dir(&self.0)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                let file = path.file_name().unwrap_or_default().to_string_lossy();
                file.starts_with(&prefix) && file.ends_with(".json")
            })
            .collect();
        assert_eq!(found.len(), 1, "one cached entry named {name}");
        found.pop().unwrap()
    }
}

impl Scratch {
    /// The names of the cache files that hold parts of entries.
    fn part_files(&self) -> Vec<String> {
        fs::read_dir(&self.0)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".part-"))
            .collect()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Builds once, with the cache, and returns the output.
fn build(scratch: &Scratch, inputs: &Inputs) -> Output {
    null3d_shaders::build_with_cache(inputs, &scratch.cache())
        .expect("the build succeeds")
        .0
}

#[test]
fn a_second_build_reuses_every_entry_and_changes_nothing() {
    let scratch = Scratch::new();
    let inputs = project(A, B);
    let first = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        first.1,
        CacheStats {
            compiled: 2,
            reused: 0
        }
    );
    let second = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        second.1,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(first.0, second.0);
}

#[test]
fn changing_one_entry_recompiles_only_that_entry() {
    let scratch = Scratch::new();
    let first = build(&scratch, &project(A, B));
    let changed = A.replace("0.5", "0.75");
    let (output, stats) =
        null3d_shaders::build_with_cache(&project(&changed, B), &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 1
        }
    );
    assert_ne!(output.shaders["a"], first.shaders["a"]);
    assert_eq!(output.shaders["b"], first.shaders["b"]);
}

#[test]
fn a_narrowed_build_does_not_reuse_the_entry_of_another_list() {
    const SOURCE: &str =
        "@fragment\nfn fs_main() -> @location(0) vec4f {\n    return vec4f(1.0);\n}\n";
    /// The vertex color bit, as `permutation::VERTEX_COLOR` gives it.
    const VERTEX_COLOR: u32 = 4;
    let variants = [(
        "v",
        "{ permutations = [\"VERTEX_COLOR\"], targets = [\"wgsl\"] }",
    )];
    let inputs = common::project(SOURCE, &variants, &[]);
    let scratch = Scratch::new();
    build(&scratch, &inputs);
    // One listed word is another set of builds, so the narrowed build compiles its entry again.
    let mut narrowed = inputs.clone();
    narrowed.only = BTreeSet::from([VERTEX_COLOR]);
    let (output, stats) = null3d_shaders::build_with_cache(&narrowed, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 0
        }
    );
    assert_eq!(output.shaders["shader"].len(), 1);
    // The same list then reuses the entry it stored.
    let (_, stats) = null3d_shaders::build_with_cache(&narrowed, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 1
        }
    );
}

#[test]
fn a_manifest_change_recompiles_the_entry_it_names() {
    let scratch = Scratch::new();
    build(&scratch, &project(A, B));
    let mut inputs = project(A, B);
    // A new variant of `a` is another set of builds, and `b` keeps the table it had.
    inputs.manifest = inputs.manifest.replace(
        "file = \"a.wgsl\"\nvariants.plain = { targets = [\"wgsl\"] }",
        "file = \"a.wgsl\"\nvariants.plain = { targets = [\"wgsl\"] }\nvariants.extra = { targets = [\"wgsl\"] }",
    );
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 1
        }
    );
    assert!(output.shaders["a"].contains_key("extra"));
}

#[test]
fn a_comment_or_a_moved_line_reuses_the_entry() {
    let scratch = Scratch::new();
    let first = build(&scratch, &project(A, B));
    // The same tokens as `A`, with a comment line, a wrapped call and other white space.
    let reflowed = "// the pass.\n#import null3d::math\n\n@fragment\nfn fs_main() -> @location(0) vec4f\n{\n\treturn vec4f(\n\t\tnull3d::math::square(0.5)\n\t); /* the end. */\n}\n";
    let (output, stats) =
        null3d_shaders::build_with_cache(&project(reflowed, B), &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(output, first);
}

#[test]
fn a_comment_in_a_library_module_reuses_the_entries_that_import_it() {
    let scratch = Scratch::new();
    let first = build(&scratch, &project(A, B));
    let mut inputs = project(A, B);
    inputs.files.insert(
        "lib/math.wgsl".to_owned(),
        format!("// a note that changes nothing.\n{}", math()),
    );
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(output, first);
}

#[test]
fn changing_a_library_module_recompiles_only_the_entries_that_import_it() {
    let scratch = Scratch::new();
    let first = build(&scratch, &project(A, B));
    let mut inputs = project(A, B);
    inputs
        .files
        .insert("lib/math.wgsl".to_owned(), changed_math());
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 1
        }
    );
    assert_ne!(
        output.shaders["a"], first.shaders["a"],
        "the entry that imports math compiles again"
    );
    assert_eq!(
        output.shaders["b"], first.shaders["b"],
        "the entry that imports nothing does not"
    );
}

#[test]
fn a_corrupted_or_missing_entry_compiles_again_with_identical_output() {
    let scratch = Scratch::new();
    let inputs = project(A, B);
    let first = build(&scratch, &inputs);

    fs::write(scratch.entry("b"), "{ this is not a cache entry").unwrap();
    let (corrupted, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 1
        }
    );
    assert_eq!(corrupted, first);

    fs::remove_file(scratch.entry("a")).unwrap();
    let (missing, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 1
        }
    );
    assert_eq!(missing, first);
}

#[test]
fn a_warm_cache_gives_the_same_output_as_a_cold_build() {
    let inputs = project(A, B);
    let uncached = null3d_shaders::build(&inputs).unwrap();

    let scratch = Scratch::new();
    let cold = build(&scratch, &inputs);
    assert_eq!(cold, uncached);

    let second = Scratch::new();
    build(&second, &inputs);
    let (warm, stats) = null3d_shaders::build_with_cache(&inputs, &second.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(warm, uncached);
}

#[test]
fn a_whole_build_reuses_every_entry_that_the_shards_stored() {
    let scratch = Scratch::new();
    let inputs = project_with_parts();
    // Each shard fills the cache with its share, as CI's jobs do, each on a machine of its own. The
    // split cuts `a` into parts, and the whole build joins them.
    let plan = ShardPlan::by_build(&inputs, 2).unwrap();
    assert!(
        (0..2).any(|index| plan.inputs(&inputs, index).parts.contains_key("a")),
        "the split cuts `a` into parts"
    );
    for index in 0..2 {
        null3d_shaders::build_with_cache(&plan.inputs(&inputs, index), &scratch.cache()).unwrap();
    }
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(output, null3d_shaders::build(&inputs).unwrap());
}

#[test]
fn the_parts_that_shards_stored_join_into_the_whole_entry() {
    let scratch = Scratch::new();
    let inputs = project_with_parts();
    for index in 0..2 {
        let (_, stats) =
            null3d_shaders::build_with_cache(&with_part(&inputs, index, 2), &scratch.cache())
                .unwrap();
        // The first part's build stores `b` too, which the second then reuses.
        assert_eq!(stats.compiled, 2 - index, "part {index} of `a`");
    }
    assert_eq!(scratch.part_files().len(), 2);
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(output, null3d_shaders::build(&inputs).unwrap());
    // The joined entry is stored whole, and its parts go.
    assert!(
        scratch.part_files().is_empty(),
        "{:?}",
        scratch.part_files()
    );
    // The next build reads the joined entry, which holds each shared text once, as an entry built
    // whole does.
    let (again, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(again, output);
    let whole = Scratch::new();
    build(&whole, &inputs);
    assert_eq!(
        shared_texts(&scratch.entry("a")),
        shared_texts(&whole.entry("a"))
    );
}

/// Builds that compile to the same text hold one copy of it in memory, as the builds that a cache
/// read gives back do, so a build that compiles every entry holds each source once.
#[test]
fn compiled_builds_with_the_same_text_hold_one_copy_of_it() {
    let output = null3d_shaders::build(&project_with_parts()).unwrap();
    let source = |name: &str| {
        let wgsl = output.shaders["a"][name].wgsl.as_ref();
        std::sync::Arc::clone(&wgsl.expect("the build targets WGSL").source)
    };
    let one = source("one");
    for name in ["two", "three", "four"] {
        assert!(
            std::sync::Arc::ptr_eq(&one, &source(name)),
            "build `{name}` holds its own copy of a text that build `one` holds"
        );
    }
}

/// The shared texts of one cache file, sorted, as the file stores them.
fn shared_texts(file: &std::path::Path) -> Vec<String> {
    let entry: serde_json::Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    let mut texts: Vec<String> = entry["texts"]
        .as_array()
        .expect("the entry has shared texts")
        .iter()
        .map(|text| text.as_str().unwrap().to_owned())
        .collect();
    assert!(!texts.is_empty(), "the entry shares texts");
    texts.sort();
    texts
}

#[test]
fn a_part_reads_its_builds_from_the_whole_entry() {
    let scratch = Scratch::new();
    let inputs = project_with_parts();
    build(&scratch, &inputs);
    let part = with_part(&inputs, 1, 2);
    let (output, stats) = null3d_shaders::build_with_cache(&part, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 0,
            reused: 2
        }
    );
    assert_eq!(output, null3d_shaders::build(&part).unwrap());
    assert!(scratch.part_files().is_empty());
}

#[test]
fn an_incomplete_set_of_parts_compiles_the_whole_entry() {
    let scratch = Scratch::new();
    let inputs = project_with_parts();
    null3d_shaders::build_with_cache(&with_part(&inputs, 0, 2), &scratch.cache()).unwrap();
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &scratch.cache()).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 1,
            reused: 1
        }
    );
    assert_eq!(output, null3d_shaders::build(&inputs).unwrap());
}

#[test]
fn another_compiler_stamp_rebuilds_every_entry() {
    let scratch = Scratch::new();
    build(&scratch, &project(A, B));
    let (_, stats) =
        null3d_shaders::build_with_cache(&project(A, B), &Cache::at(&scratch.0, "other")).unwrap();
    assert_eq!(
        stats,
        CacheStats {
            compiled: 2,
            reused: 0
        }
    );
}

/// A shader whose builds only WebGPU draws, only WebGL2 draws and both draw, with one permutation
/// word that WebGL2 alone builds.
fn project_with_both_paths() -> Inputs {
    let mut inputs = project(A, B);
    inputs.manifest = r#"[shaders.a]
file = "a.wgsl"
pipelines.draw = { vertex = "vs_main", fragment = "fs_main" }
variants.webgpu = { permutations = ["TONE_MAP"], targets = ["wgsl"] }
variants.webgl2 = { permutations = ["TONE_MAP", "BLOOM"], targets = ["glsl"] }
variants.shared = { targets = ["wgsl", "glsl"] }

[shaders.b]
file = "b.wgsl"
variants.plain = { targets = ["wgsl"] }
"#
    .to_owned();
    inputs.files.insert(
        "a.wgsl".to_owned(),
        format!(
            "{A}\n@vertex\nfn vs_main(@location(0) at: vec4f) -> @builtin(position) vec4f {{\n    return at;\n}}\n"
        ),
    );
    inputs
}

/// `inputs` for WebGPU alone.
fn webgpu_only(inputs: &Inputs) -> Inputs {
    Inputs {
        webgpu_only: true,
        ..inputs.clone()
    }
}

/// Builds `inputs` with the scratch folder's cache, and counts the variants that the run compiled.
fn build_counted(scratch: &Scratch, inputs: &Inputs) -> (Output, usize) {
    let compiled = AtomicUsize::new(0);
    let (output, _) =
        null3d_shaders::build_with_cache_reporting(inputs, &scratch.cache(), &|_, _| {
            compiled.fetch_add(1, Ordering::Relaxed);
        })
        .unwrap();
    (output, compiled.into_inner())
}

#[test]
fn a_build_for_webgpu_compiles_no_build_of_webgl2() {
    let scratch = Scratch::new();
    let inputs = project_with_both_paths();
    let (small, compiled) = build_counted(&scratch, &webgpu_only(&inputs));
    // The two words of the WebGPU variant, the shared variant and the other shader's one build.
    assert_eq!(compiled, 4);
    let names: Vec<&String> = small.shaders["a"].keys().collect();
    assert_eq!(names, ["shared", "webgpu", "webgpu_tone_map"]);
    assert!(
        small
            .shaders
            .values()
            .flat_map(BTreeMap::values)
            .all(|variant| variant.wgsl.is_some() && variant.glsl.is_none())
    );
}

#[test]
fn a_build_for_webgpu_gives_the_same_wgsl_files_as_a_build_of_both_paths() {
    let inputs = project_with_both_paths();
    let full = null3d_shaders::build(&inputs).unwrap();
    let small = null3d_shaders::build(&webgpu_only(&inputs)).unwrap();
    for (shader, variants) in &full.shaders {
        for (name, variant) in variants {
            let held = small.shaders[shader].get(name);
            assert_eq!(
                held.and_then(|held| held.wgsl.as_ref()),
                variant.wgsl.as_ref(),
                "{shader}.{name}"
            );
        }
    }
}

#[test]
fn builds_of_one_path_and_of_both_repeat_none_of_each_others_compiles() {
    let inputs = project_with_both_paths();
    let whole = null3d_shaders::build(&inputs).unwrap();
    let small = null3d_shaders::build(&webgpu_only(&inputs)).unwrap();

    // An app's build first: the whole build then compiles the WebGL2 builds alone.
    let scratch = Scratch::new();
    build_counted(&scratch, &webgpu_only(&inputs));
    let (output, compiled) = build_counted(&scratch, &inputs);
    assert_eq!(compiled, 4, "the four words of the WebGL2 variant");
    assert_eq!(output, whole);

    // The whole build first: the app's build then compiles nothing.
    let scratch = Scratch::new();
    assert_eq!(build_counted(&scratch, &inputs).1, 8);
    let (output, compiled) = build_counted(&scratch, &webgpu_only(&inputs));
    assert_eq!(compiled, 0);
    assert_eq!(output, small);
}

#[test]
fn a_build_for_webgpu_joins_the_parts_that_shards_of_both_paths_stored() {
    let scratch = Scratch::new();
    let inputs = project_with_both_paths();
    for index in 0..2 {
        build_counted(&scratch, &with_part(&inputs, index, 2));
    }
    let (output, compiled) = build_counted(&scratch, &webgpu_only(&inputs));
    assert_eq!(compiled, 0);
    assert_eq!(
        output,
        null3d_shaders::build(&webgpu_only(&inputs)).unwrap()
    );
    // The WebGL2 half keeps its parts, which the next whole build joins.
    assert_eq!(scratch.part_files().len(), 2);
    let (output, compiled) = build_counted(&scratch, &inputs);
    assert_eq!(compiled, 0);
    assert_eq!(output, null3d_shaders::build(&inputs).unwrap());
    assert!(scratch.part_files().is_empty());
}

#[test]
fn a_build_for_webgpu_names_the_words_that_webgl2_alone_builds() {
    let inputs = project_with_both_paths();
    let small = null3d_shaders::build(&webgpu_only(&inputs)).unwrap();
    // `TONE_MAP` is a bit that a device fixes, so the list names the word without it.
    let bloom = null3d_gpu::drawlist::permutation::bit("BLOOM").unwrap();
    assert_eq!(small.webgl2_words, Some(BTreeSet::from([bloom])));
    assert_eq!(null3d_shaders::build(&inputs).unwrap().webgl2_words, None);
}
