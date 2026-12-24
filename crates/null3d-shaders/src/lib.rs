//! The WGSL shader library, import resolution, GLSL translation and reflection.
//!
//! The shader build reads the manifest, composes each variant of each entry shader with the
//! library modules it imports, checks and validates the result, and writes TypeScript modules
//! that hold WGSL for WebGPU and GLSL ES 3.00 with reflection for WebGL2. Browsers then need no
//! shader translator. Build tools compile other shaders the same way with a [`Compiler`]. Paths
//! below are relative to the repository root:
//!
//! - [`MANIFEST_PATH`] lists the entry shaders, their render pipelines and their variants.
//! - [`SHADER_DIR`] holds the entry shaders, and its `lib` folder holds the library modules, which
//!   shaders import as `null3d::<file name>`.
//! - [`OUTPUT_PATH`] is the main generated module. The device modules sit beside it in
//!   [`OUTPUT_DIR`], one for each target and each value of the permutation bits that a device
//!   fixes, with the builds of the shaders that load by device. The builds of each feature that
//!   loads on first use go into device modules of their own there, and each shader that loads on
//!   a feature's first use as a whole has a module of its own for each target.

mod cache;
mod composition;
mod effect;
mod features;
mod flatten;
mod glsl;
mod half;
mod library;
mod literals;
mod manifest;
mod material;
mod names;
mod narrow;
mod output;
mod pieces;
mod places;
mod position;
mod problem;
mod scan;
mod shards;
mod sky_layer;
mod textures;
mod typescript;
mod uniforms;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
#[cfg(not(target_arch = "wasm32"))]
use std::num::NonZeroUsize;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use naga::valid::{Capabilities, ModuleInfo, ValidationFlags, Validator};
use naga_oil::compose::NagaModuleDescriptor;
use naga_oil::compose::preprocess::Preprocessor;
use null3d_gpu::drawlist::permutation;
use serde::{Deserialize, Serialize};

pub use cache::{Cache, CacheStats};
pub use effect::{EffectOutput, EffectPieces, EffectSource, PostTemplates};
pub use features::ALLOWED_LANGUAGE_FEATURES;
pub use library::ModuleSource;
pub use literals::literals_safari_refuses;
pub use manifest::{BUILD_BUDGET, BuildCounts, Manifest, Pipeline, Target, Variant};
pub use material::{MaterialOutput, MaterialSource, MaterialTemplate, OneBuild, Share};
pub use narrow::narrowed;
pub use output::{
    Binding, FEATURE_JOIN, FirstUseFeatures, GlslProgram, GlslStage, GlslTexture, GlslUniformBlock,
    Output, Response, VariantOutput, WgslOutput,
};
pub use pieces::{GlslPiece, PieceOutput, WgslPiece};
pub use position::Position;
pub use problem::{BuildError, Problem};
pub use shards::{Part, Shard, ShardPlan, entry_costs};
pub use sky_layer::{SkyLayerOutput, SkyLayerSource, SkyLayerTemplates};
pub use textures::Texture;
pub use typescript::ModuleSet;
pub use uniforms::Uniform;

use library::{Composers, Library, View, composed_defs};
use manifest::Build;
use names::{HostNames, Naming};

/// The manifest.
pub const MANIFEST_PATH: &str = "crates/null3d-shaders/shaders.toml";
/// The folder of entry shaders, with the library modules in its `lib` folder.
pub const SHADER_DIR: &str = "crates/null3d-shaders/wgsl";
/// The folder of the generated TypeScript modules.
pub const OUTPUT_DIR: &str = "packages/engine/src/generated";
/// The main generated TypeScript module.
pub const OUTPUT_PATH: &str = "packages/engine/src/generated/shaders.ts";
/// The command that regenerates the output, as error messages name it.
pub const COMMAND: &str = "bun run shaders";

/// The shader def of every variant of a host of effects' pieces, and of each piece's builds.
const EFFECT_HOST: &str = "EFFECT_HOST";

/// What WebGPU allows every shader without optional features: multisampled shading, cube map
/// arrays, the half-float packing functions and external textures. Validation grants nothing
/// else, so a shader that needs an optional feature fails the build.
const WEBGPU_BASELINE: Capabilities = Capabilities::MULTISAMPLED_SHADING
    .union(Capabilities::CUBE_ARRAY_TEXTURES)
    .union(Capabilities::SHADER_FLOAT16_IN_FLOAT32)
    .union(Capabilities::TEXTURE_EXTERNAL);

/// The build's inputs: the manifest text and every WGSL file in the shader folder.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Inputs {
    /// The manifest text.
    pub manifest: String,
    /// WGSL sources by path relative to the shader folder, with `/` separators. Library modules
    /// are the files in `lib/`.
    pub files: BTreeMap<String, String>,
    /// Entries that build one part of their builds alone, by name, as a shard of a split by build
    /// ([`ShardPlan::by_build`]) holds them. Every other entry builds whole. Such an entry's
    /// output lacks the other parts' builds, so the build neither reads nor stores it in the
    /// per-entry cache, whose key covers the whole entry.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub parts: BTreeMap<String, Part>,
    /// The permutation words to build, as a production build lists the ones its scenes use, or
    /// empty to build every word. The list holds each word without the bits that a device fixes,
    /// so one list serves every device module. A variant builds each word it can make, which is
    /// the build whose own bits equal the listed word once those device bits are cleared. A word
    /// that a variant cannot make builds nothing there, so one list serves every template.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub only: BTreeSet<u32>,
    /// True to build the variants that WebGPU draws and no other, as a native app needs, which has
    /// no WebGL2. The output then names the permutation words that only WebGL2 builds.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub webgpu_only: bool,
}

impl Inputs {
    /// Reads the manifest and every `.wgsl` file below the shader folder of the repository at
    /// `root`. Line endings become `\n`.
    pub fn read(root: &Path) -> Result<Self, BuildError> {
        let manifest = read_text(root, MANIFEST_PATH)?;
        let mut files = BTreeMap::new();
        collect_wgsl(root, SHADER_DIR, "", &mut files)?;
        Ok(Self {
            manifest,
            files,
            parts: BTreeMap::new(),
            only: BTreeSet::new(),
            webgpu_only: false,
        })
    }
}

fn read_text(root: &Path, path: &str) -> Result<String, BuildError> {
    fs::read_to_string(root.join(path))
        .map(|text| text.replace("\r\n", "\n"))
        .map_err(|e| Problem::in_file(path, format!("cannot read the file: {e}")).into())
}

fn collect_wgsl(
    root: &Path,
    dir: &str,
    prefix: &str,
    files: &mut BTreeMap<String, String>,
) -> Result<(), BuildError> {
    let mut entries = fs::read_dir(root.join(dir))
        .and_then(|entries| entries.collect::<Result<Vec<_>, _>>())
        .map_err(|e| Problem::in_file(dir, format!("cannot list the folder: {e}")))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() {
            let nested = format!("{dir}/{name}");
            collect_wgsl(root, &nested, &format!("{prefix}{name}/"), files)?;
        } else if name.ends_with(".wgsl") {
            let text = read_text(root, &format!("{dir}/{name}"))?;
            files.insert(format!("{prefix}{name}"), text);
        }
    }
    Ok(())
}

/// The display path of a file in the shader folder.
fn shader_path(relative: &str) -> String {
    format!("{SHADER_DIR}/{relative}")
}

/// Builds every variant in the manifest.
pub fn build(inputs: &Inputs) -> Result<Output, BuildError> {
    build_with_cache(inputs, &Cache::disabled()).map(|(output, _)| output)
}

/// Builds every variant in the manifest, reusing each entry's compiled output from `cache` when
/// the entry and the library modules it imports are unchanged. Returns the output and how many
/// entries it compiled and how many it reused.
pub fn build_with_cache(
    inputs: &Inputs,
    cache: &Cache,
) -> Result<(Output, CacheStats), BuildError> {
    build_with_cache_reporting(inputs, cache, &|_, _| {})
}

/// How much of a build is done, as the number of variants compiled and the number to compile. The
/// build calls it from its worker threads after each variant, once per variant, so a caller that
/// reports progress does its own throttling.
pub type Progress<'a> = &'a (dyn Fn(usize, usize) + Sync);

/// [`build_with_cache`], reporting each compiled variant to `progress`.
pub fn build_with_cache_reporting(
    inputs: &Inputs,
    cache: &Cache,
    progress: Progress<'_>,
) -> Result<(Output, CacheStats), BuildError> {
    let manifest = parse_manifest(inputs)?;
    let mut compiler = Compiler::new(&inputs.files)?;
    compiler.engine = true;
    compiler.only = inputs.only.clone();
    check_files(inputs, &manifest).or(())?;

    let mut errors = BuildError::default();
    let mut output = Output {
        listed: inputs.only.clone(),
        webgl2_words: inputs
            .webgpu_only
            .then(|| webgl2_words(&manifest, &inputs.only)),
        ..Default::default()
    };
    let mut stats = CacheStats::default();
    let entries = build_entries(
        compiler,
        &manifest,
        inputs,
        cache,
        progress,
        &mut errors,
        &mut stats,
    )?;
    for ((shader_name, shader), variants) in manifest.shaders.iter().zip(entries) {
        if !shader.writes_modules() {
            continue;
        }
        output.shaders.insert(shader_name.clone(), variants);
        let pipelines = shader.pipelines.keys().cloned().collect();
        output.pipelines.insert(shader_name.clone(), pipelines);
        if shader.by_device {
            output.by_device.insert(shader_name.clone());
        }
        if shader.first_use {
            output.first_use_shaders.insert(shader_name.clone());
        }
    }
    for (feature, first_use) in &manifest.first_use {
        for shader in &first_use.shaders {
            output
                .first_use
                .shaders
                .insert(shader.clone(), feature.clone());
        }
        for bit in first_use
            .bits
            .iter()
            .filter_map(|bit| permutation::bit(bit))
        {
            output.first_use.bits.insert(bit, feature.clone());
        }
        for name in &first_use.bits {
            let Some(bit) = permutation::bit(name) else {
                continue;
            };
            // A bit whose manifest entry names its shaders counts only for those shaders, and one
            // that names another feature too counts only for a template that lists its name
            // ([`output::shared_bits`], decision record D-156).
            if let Some(shaders) = first_use.bit_shaders.get(name) {
                output.first_use.limited |= bit;
                for shader_name in shaders {
                    *output
                        .first_use
                        .listed
                        .entry(shader_name.clone())
                        .or_default() |= bit;
                }
                continue;
            }
            if output::shared_bits() & bit == 0 {
                continue;
            }
            for (shader_name, shader) in &manifest.shaders {
                if shader
                    .variants
                    .values()
                    .any(|variant| variant.permutations.contains(name))
                {
                    *output
                        .first_use
                        .listed
                        .entry(shader_name.clone())
                        .or_default() |= bit;
                }
            }
        }
    }
    errors.or(output).map(|output| (output, stats))
}

/// The permutation words, without the bits that a device fixes, that the written modules hold for
/// WebGL2 and for no WebGPU build. A build without WebGL2 names them, because a project's shader
/// list may hold a word that a WebGL2 page recorded.
fn webgl2_words(manifest: &Manifest, only: &BTreeSet<u32>) -> BTreeSet<u32> {
    let words = |half: Half| -> BTreeSet<u32> {
        manifest
            .shaders
            .values()
            .filter(|shader| shader.writes_modules())
            .flat_map(|shader| {
                planned_builds(&shader.variants, only, |_, variant, _| {
                    Half::of(variant) == half
                })
            })
            .map(|(_, build)| build.permutation & !permutation::DEVICE)
            .collect()
    };
    &words(Half::WebGl2) - &words(Half::WebGpu)
}

/// The names of the builds that each entry of `inputs` makes, in build order, by entry: every
/// build, or its part's builds when the inputs give the entry a part.
pub fn build_names(inputs: &Inputs) -> Result<BTreeMap<String, Vec<String>>, BuildError> {
    let manifest = parse_manifest(inputs)?;
    Ok(manifest
        .shaders
        .iter()
        .map(|(name, shader)| {
            let part = inputs.parts.get(name).copied().unwrap_or(Part::WHOLE);
            let builds = planned_builds(&shader.variants, &inputs.only, |place, _, _| {
                part.holds(place)
            });
            let names = builds.into_iter().map(|(_, build)| build.name).collect();
            (name.clone(), names)
        })
        .collect())
}

/// The manifest of `inputs`, parsed and checked, with each problem named against the manifest's
/// file.
fn parse_manifest(inputs: &Inputs) -> Result<Manifest, BuildError> {
    Manifest::parse(&inputs.manifest).map_err(|messages| {
        messages
            .into_iter()
            .map(|message| Problem::in_file(MANIFEST_PATH, message))
            .collect::<BuildError>()
    })
}

/// One half of an entry's builds. The cache keeps the halves apart, so a build for WebGPU alone
/// reads and writes its own half, and a build of both takes that half as it is and compiles only
/// the other one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Half {
    /// The builds that WebGPU draws, with the few that serve WebGL2 too.
    WebGpu,
    /// The builds that WebGL2 alone draws.
    WebGl2,
}

impl Half {
    /// The half that holds the builds of `variant`.
    fn of(variant: &Variant) -> Self {
        if variant.has(Target::Wgsl) {
            Self::WebGpu
        } else {
            Self::WebGl2
        }
    }

    /// The halves that a build of `inputs` makes.
    fn made(inputs: &Inputs) -> &'static [Self] {
        if inputs.webgpu_only {
            &[Self::WebGpu]
        } else {
            &[Self::WebGpu, Self::WebGl2]
        }
    }

    /// The name under which the cache keeps this half of the entry `shader`.
    #[cfg(not(target_arch = "wasm32"))]
    fn cache_name(self, shader: &str) -> String {
        match self {
            Self::WebGpu => format!("{shader}.webgpu"),
            Self::WebGl2 => format!("{shader}.webgl2"),
        }
    }
}

/// One build of a manifest entry: the entry's place in the manifest, its variant and the build.
struct Job<'a> {
    entry: usize,
    variant: &'a Variant,
    build: Build,
}

/// One build's result: the output it wrote, its warnings, and the library files whose text
/// decided it, as paths relative to the entry's folder. The cache stores them so that a later run
/// compiles the entry again when any of them changes.
struct Built {
    output: VariantOutput,
    warnings: Vec<Problem>,
    /// For the build of a host of pieces without a piece, what it names, which its pieces' builds
    /// take.
    host: Option<HostNames>,
    /// The shader compiler that a page or a bundler loads keeps no cache, so its builds record no
    /// files.
    #[cfg(not(target_arch = "wasm32"))]
    files: Vec<String>,
}

/// One half of an entry as the cache answered it: its builds, or the key to store them under once
/// they are compiled. The shader compiler keeps no cache, so it has no key.
type Cached = Result<BTreeMap<String, VariantOutput>, Option<String>>;

/// The variants of every entry, in the manifest's order. Each half of an entry ([`Half`]) comes
/// from the cache when it holds it; the builds of the other halves compile together, spread over
/// the machine's cores. An entry that the inputs give a part builds only that part's builds, and
/// the cache keeps them as that part of each half, under the half's key, which a later build of the
/// whole entry joins. Problems go to `errors` in the order that building one entry after another
/// gives. An entry with a problem returns whatever it built, which the caller discards; it is never
/// stored, so a later run compiles it again.
fn build_entries(
    mut compiler: Compiler,
    manifest: &Manifest,
    inputs: &Inputs,
    cache: &Cache,
    progress: Progress<'_>,
    errors: &mut BuildError,
    stats: &mut CacheStats,
) -> Result<Vec<BTreeMap<String, VariantOutput>>, BuildError> {
    // The listed words, as the cache key names them: an entry built for one list is not the entry
    // that a build of another list may reuse. The shader compiler has no cache, so it names none.
    #[cfg(not(target_arch = "wasm32"))]
    let listed = inputs
        .only
        .iter()
        .map(|word| format!("{word:08x}"))
        .collect::<Vec<_>>()
        .join(",");
    let shaders: Vec<_> = manifest.shaders.iter().collect();
    let mut found: Vec<Vec<(Half, Cached)>> = Vec::with_capacity(shaders.len());
    let mut jobs = Vec::new();
    for (entry, (shader_name, shader)) in shaders.iter().enumerate() {
        let part = inputs.parts.get(shader_name.as_str()).copied();
        let planned = |taken: &dyn Fn(Half) -> bool| {
            let part = part.unwrap_or(Part::WHOLE);
            planned_builds(&shader.variants, &inputs.only, |place, variant, _| {
                part.holds(place) && taken(Half::of(variant))
            })
        };
        // A half that no variant belongs to has no builds in any part, so it is neither read nor
        // stored.
        let halves = Half::made(inputs).iter().copied().filter(|&half| {
            shader
                .variants
                .values()
                .any(|variant| Half::of(variant) == half)
        });
        // The cache is off in the shader compiler, which a page or a bundler loads, so its key and
        // its manifest table leave no trace there. A part of an entry's builds is kept under the
        // whole half's key, beside the part.
        #[cfg(not(target_arch = "wasm32"))]
        let cached: Vec<(Half, Cached)> = {
            let table = toml::to_string(shader).unwrap_or_default();
            let source = &inputs.files[&shader.file];
            halves
                .map(|half| {
                    let name = half.cache_name(shader_name);
                    let key = cache.key(&name, &shader.file, source, &table, &listed);
                    let found = match part {
                        Some(part) => {
                            let builds: Vec<String> = planned(&|planned| planned == half)
                                .into_iter()
                                .map(|(_, build)| build.name)
                                .collect();
                            cache.load_part(&name, &key, part, &builds, &inputs.files)
                        }
                        None => cache.load(&name, &key, &inputs.files),
                    };
                    (half, found.ok_or(Some(key)))
                })
                .collect()
        };
        #[cfg(target_arch = "wasm32")]
        let cached: Vec<(Half, Cached)> = {
            let _ = (shader_name, cache);
            halves.map(|half| (half, Err(None))).collect()
        };
        let missing = |half: Half| {
            cached
                .iter()
                .any(|(of, found)| *of == half && found.is_err())
        };
        if cached.iter().any(|(_, found)| found.is_err()) {
            stats.compiled += 1;
        } else if !cached.is_empty() {
            stats.reused += 1;
        }
        let builds = planned(&missing).into_iter();
        jobs.extend(builds.map(|(variant, build)| Job {
            entry,
            variant,
            build,
        }));
        found.push(cached);
    }

    let mut results = compile_jobs(&mut compiler, &shaders, inputs, &jobs, progress)?
        .into_iter()
        .zip(&jobs)
        .peekable();
    let mut entries = Vec::with_capacity(shaders.len());
    for (entry, ((shader_name, shader), cached)) in shaders.iter().zip(found).enumerate() {
        let mut built: Vec<(Half, BTreeMap<String, VariantOutput>)> = Vec::new();
        let mut failed = false;
        // The library files the entry's builds read, which the cache invalidates the entry on.
        #[cfg(not(target_arch = "wasm32"))]
        let mut files: BTreeSet<String> = BTreeSet::new();
        while let Some((result, job)) = results.next_if(|(_, job)| job.entry == entry) {
            match result {
                Ok(build) => {
                    let half = Half::of(job.variant);
                    let name = job.build.name.clone();
                    match built.iter_mut().find(|(of, _)| *of == half) {
                        Some((_, builds)) => {
                            builds.insert(name, build.output);
                        }
                        None => built.push((half, BTreeMap::from([(name, build.output)]))),
                    }
                    #[cfg(not(target_arch = "wasm32"))]
                    files.extend(build.files);
                }
                Err(problems) => {
                    failed = true;
                    let label = format!("{shader_name}.{}", job.build.name);
                    errors.add(problems, Some(&label));
                }
            }
        }
        // A build reads the modules its own definitions pull in. The entry's text also names every
        // module it imports, with the ones behind definitions that no build sets, so the entry's
        // own imports join them.
        #[cfg(not(target_arch = "wasm32"))]
        let deps: Vec<String> = {
            files.extend(compiler.library.imported_files(&inputs.files[&shader.file]));
            files.into_iter().collect()
        };
        let mut variants = BTreeMap::new();
        for (half, cached) in cached {
            let key = match cached {
                Ok(mut held) => {
                    variants.append(&mut held);
                    continue;
                }
                Err(key) => key,
            };
            let mut compiled = built
                .iter_mut()
                .find(|(of, _)| *of == half)
                .map(|(_, builds)| std::mem::take(builds))
                .unwrap_or_default();
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(key) = key.filter(|_| !failed && cache.is_on()) {
                let name = half.cache_name(shader_name);
                match inputs.parts.get(shader_name.as_str()) {
                    Some(&part) => {
                        cache.store_part(&name, &key, part, &deps, &inputs.files, &compiled);
                    }
                    None => cache.store(&name, &key, &deps, &inputs.files, &compiled),
                }
            }
            #[cfg(target_arch = "wasm32")]
            let _ = (key, failed, shader);
            variants.append(&mut compiled);
        }
        // The builds that serve both paths are cached with both outputs, and a build for WebGPU
        // alone gives away the other path's.
        if inputs.webgpu_only {
            for variant in variants.values_mut() {
                variant.glsl = None;
            }
        }
        entries.push(variants);
    }
    Ok(entries)
}

/// Compiles each job's build, with the results in the jobs' order. The builds are independent,
/// so they spread over the machine's cores, each thread with a compiler of its own. The shader
/// compiler that a page or a bundler loads is built for WebAssembly, which has no threads there,
/// so it compiles them one after another. The results hold each source text once: a build's
/// sources become the copies that earlier builds with the same texts made.
fn compile_jobs(
    compiler: &mut Compiler,
    shaders: &[(&String, &manifest::Shader)],
    inputs: &Inputs,
    jobs: &[Job],
    progress: Progress<'_>,
) -> Result<Vec<Result<Built, Vec<Problem>>>, BuildError> {
    let next = AtomicUsize::new(0);
    let finished = AtomicUsize::new(0);
    let total = jobs.len();
    let sources = output::SharedSources::default();
    let fresh_composers = composer_builds();
    let work = |compiler: &mut Compiler| {
        let mut done = Vec::new();
        let mut since_fresh = 0;
        loop {
            let index = next.fetch_add(1, Ordering::Relaxed);
            let Some(job) = jobs.get(index) else {
                return done;
            };
            if fresh_composers.is_some_and(|builds| since_fresh >= builds) {
                compiler.composers = Composers::default();
                since_fresh = 0;
            }
            since_fresh += 1;
            let shader = shaders[job.entry].1;
            // The engine's own builds fail on every warning, so a build that passes has none.
            let mut result = compiler.variant(
                &shader_path(&shader.file),
                &inputs.files[&shader.file],
                &shader.pipelines,
                job.variant,
                &job.build,
                None,
            );
            if let Ok(built) = &mut result {
                sources.share(&mut built.output);
            }
            done.push((index, result));
            progress(finished.fetch_add(1, Ordering::Relaxed) + 1, total);
        }
    };
    let mut helpers = (1..threads(jobs.len()))
        .map(|_| {
            Compiler::new(&inputs.files).map(|mut helper| {
                helper.engine = true;
                helper
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut done = if helpers.is_empty() {
        work(compiler)
    } else {
        let work = &work;
        std::thread::scope(|scope| {
            let threads: Vec<_> = helpers
                .iter_mut()
                .map(|helper| scope.spawn(move || work(helper)))
                .collect();
            let mut done = work(compiler);
            for thread in threads {
                match thread.join() {
                    Ok(more) => done.extend(more),
                    Err(panic) => std::panic::resume_unwind(panic),
                }
            }
            done
        })
    };
    done.sort_unstable_by_key(|&(index, _)| index);
    Ok(done.into_iter().map(|(_, result)| result).collect())
}

/// How many builds a thread compiles before its composers start again empty. A composer keeps the
/// library modules it built for every set of shader defs it has met. So what a thread holds grows
/// with each new set that its builds bring, and starting again bounds it. D-235 gives the effect.
const COMPOSER_BUILDS: usize = 200;

/// [`COMPOSER_BUILDS`], or the count that NULL3D_SHADER_COMPOSER_BUILDS sets, where zero keeps the
/// modules for the whole run.
fn composer_builds() -> Option<usize> {
    std::env::var("NULL3D_SHADER_COMPOSER_BUILDS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .map_or(Some(COMPOSER_BUILDS), |count| (count > 0).then_some(count))
}

/// How many threads compile `jobs` builds: one for each core, and no more than there are builds.
#[cfg(not(target_arch = "wasm32"))]
fn threads(jobs: usize) -> usize {
    let cores = std::thread::available_parallelism().map_or(1, NonZeroUsize::get);
    // A machine that several checkouts build on at once stays usable when one build leaves cores
    // for the others: NULL3D_SHADER_THREADS caps it, and an unset or zero value keeps every core.
    let cap = std::env::var("NULL3D_SHADER_THREADS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|count| *count > 0)
        .unwrap_or(cores);
    cores.min(cap).min(jobs).max(1)
}

/// WebAssembly has no threads in a page or a bundler, so its builds compile on one.
#[cfg(target_arch = "wasm32")]
fn threads(_jobs: usize) -> usize {
    1
}

/// The builds of an entry's variants in build order, each with its variant, that `keep` takes. It
/// gets each build's place in that order, counted from 0, its variant and its permutation word.
/// `only` names the words to build, and an empty set builds every build.
fn planned_builds<'a>(
    variants: &'a BTreeMap<String, Variant>,
    only: &BTreeSet<u32>,
    keep: impl Fn(usize, &Variant, u32) -> bool,
) -> Vec<(&'a Variant, Build)> {
    let mut planned = Vec::new();
    let mut place = 0;
    for (name, variant) in variants {
        for build in variant.builds(name) {
            // A recording lists the words without the bits that a device fixes, so one list holds
            // the words of every device module. A build matches its word with those bits cleared.
            let word = build.permutation;
            let listed = only.is_empty()
                || only.contains(&word)
                || only.contains(&(word & !permutation::DEVICE));
            if listed && keep(place, variant, build.permutation) {
                planned.push((variant, build));
            }
            place += 1;
        }
    }
    planned
}

/// The words that a request for a project's own shader lists, as [`Compiler::variants`] takes
/// them, with the word without any bit, whose WebGPU build gives a material's vertex inputs. None
/// builds every word.
pub(crate) fn listed_words(words: Option<&BTreeSet<u32>>) -> Option<BTreeSet<u32>> {
    words.map(|words| words.iter().copied().chain([0]).collect())
}

/// The permutation bits of every build of `variants`, whichever of them a call builds.
pub(crate) fn every_bit(variants: &BTreeMap<String, Variant>) -> u32 {
    planned_builds(variants, &BTreeSet::new(), |_, _, _| true)
        .iter()
        .fold(0, |bits, (_, build)| bits | build.permutation)
}

/// Checks that every entry shader the manifest names exists, that every entry shader is in the
/// manifest, and that WGSL directives sit where the composer keeps them.
fn check_files(inputs: &Inputs, manifest: &Manifest) -> BuildError {
    let mut errors = BuildError::default();
    for (name, shader) in &manifest.shaders {
        if !inputs.files.contains_key(&shader.file) {
            let message = format!(
                "shaders.{name}.file names \"{}\", which does not exist in {SHADER_DIR}.",
                shader.file
            );
            errors.add([Problem::in_file(MANIFEST_PATH, message)], None);
        }
    }
    for (file, source) in &inputs.files {
        let path = shader_path(file);
        if manifest.shaders.values().any(|shader| shader.file == *file) {
            errors.add(features::check_directive_placement(&path, source), None);
        } else if !library::is_library_file(file) {
            let message = format!(
                "this entry shader is not in {MANIFEST_PATH}, so nothing builds it. Add a [shaders.<name>] table for it, or move a library module into lib/."
            );
            errors.add([Problem::in_file(&path, message)], None);
        }
    }
    errors
}

/// One shader for a [`Compiler`]: its WGSL, the path that messages name, its render pipelines and
/// its variants.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShaderSource {
    /// The file the shader comes from, as messages name it.
    pub path: String,
    /// The WGSL source.
    pub source: String,
    /// Render pipelines by name. WebGL2 gets one GLSL program for each, so a variant that targets
    /// GLSL needs at least one.
    #[serde(default)]
    pub pipelines: BTreeMap<String, Pipeline>,
    /// Builds of the shader by name.
    pub variants: BTreeMap<String, Variant>,
    /// The modules of the project that the WGSL may import.
    #[serde(default)]
    pub modules: Vec<ModuleSource>,
}

/// Compiles shaders that import the library modules. Each variant is composed with the modules
/// it imports, checked against the portable language features, validated, and written as WGSL,
/// GLSL ES 3.00 or both. The compiler keeps the library modules it composed for later variants.
pub struct Compiler {
    library: Library,
    preprocessor: Preprocessor,
    composers: Composers,
    /// The builds of the hosts that effects' pieces join, without a piece, and what each names, by
    /// host and variant.
    hosts: HashMap<String, (VariantOutput, HostNames)>,
    /// True for the engine's own shaders, which fail on what a target browser or phone cannot
    /// compile. Users' shaders build with a warning instead.
    engine: bool,
    /// Warnings of the builds since the last [`Compiler::take_warnings`].
    warnings: BuildError,
    /// The permutation words to build, or empty to build every word.
    only: BTreeSet<u32>,
}

impl Compiler {
    /// A compiler for shaders that import the library modules among `files`: the files in `lib/`,
    /// by path relative to the shader folder. It ignores the other files.
    pub fn new(files: &BTreeMap<String, String>) -> Result<Self, BuildError> {
        Ok(Self {
            library: Library::load(files).map_err(BuildError::from_iter)?,
            preprocessor: Preprocessor::default(),
            composers: Composers::default(),
            hosts: HashMap::new(),
            engine: false,
            warnings: BuildError::default(),
            only: BTreeSet::new(),
        })
    }

    /// The warnings of the builds since the last call, each once with every build that has it:
    /// calls that a target browser cannot compile, and more values between the stages than some
    /// phones have room for, in users' shaders.
    pub fn take_warnings(&mut self) -> Vec<Problem> {
        std::mem::take(&mut self.warnings).problems
    }

    /// Builds only the builds whose permutation word is one of `words`, and every build when the
    /// list is empty. A recording asks for the words a device holds; a test asks for the build it
    /// reads, so it compiles what it checks and no more.
    pub fn build_only(&mut self, words: impl IntoIterator<Item = u32>) {
        self.only = words.into_iter().collect();
    }

    /// Makes `modules` the modules of the project that shaders may import, in place of the last
    /// ones. It checks their import paths and their imports of each other.
    fn use_modules(&mut self, modules: &[ModuleSource]) -> Result<(), BuildError> {
        if self.library.holds(modules) {
            return Ok(());
        }
        self.composers
            .set_project(&mut self.library, modules)
            .map_err(BuildError::from_iter)
    }

    /// Checks the modules that a project shares between its shaders, and gives the import path of
    /// each, in their order. A shader that uses a module finds the problems in its functions.
    pub fn check_modules(&mut self, modules: &[ModuleSource]) -> Result<Vec<String>, BuildError> {
        self.use_modules(modules)?;
        Ok(self.library.project_names())
    }

    /// Compiles every variant of a shader. The same problem in several variants is listed once,
    /// with the name of each variant.
    pub fn compile(
        &mut self,
        shader: &ShaderSource,
    ) -> Result<BTreeMap<String, VariantOutput>, BuildError> {
        self.use_modules(&shader.modules)?;
        manifest::check_builds("", &shader.pipelines, &shader.variants)
            .into_iter()
            .map(Problem::general)
            .collect::<BuildError>()
            .or(())?;
        features::check_directive_placement(&shader.path, &shader.source)
            .into_iter()
            .collect::<BuildError>()
            .or(())?;
        let mut errors = BuildError::default();
        let built = self.variants(
            &shader.path,
            &shader.source,
            &shader.pipelines,
            &shader.variants,
            None,
            None,
            None,
            &str::to_owned,
            &mut errors,
        );
        errors.or(built)
    }

    /// Builds the variants of one entry shader, each once for every combination of its
    /// permutation bits, by build name: all of them, or the builds that `pick` takes. `words`
    /// narrows them to a project's listed words, in place of the compiler's own list. `host` says
    /// that the builds are a piece's builds of a host's variant, and what that variant's own build
    /// names. Problems go to `errors`, each named with the `label` of its build.
    #[allow(clippy::too_many_arguments)]
    fn variants(
        &mut self,
        path: &str,
        source: &str,
        pipelines: &BTreeMap<String, Pipeline>,
        variants: &BTreeMap<String, Variant>,
        pick: Option<material::Pick>,
        words: Option<&BTreeSet<u32>>,
        host: Option<&HostNames>,
        label: &dyn Fn(&str) -> String,
        errors: &mut BuildError,
    ) -> BTreeMap<String, VariantOutput> {
        let mut built = BTreeMap::new();
        let held = |place, variant: &Variant, permutation| {
            pick.is_none_or(|pick| pick.holds(place, variant, permutation))
        };
        let planned = planned_builds(variants, words.unwrap_or(&self.only), held);
        for (variant, build) in planned {
            match self.variant(path, source, pipelines, variant, &build, host) {
                Ok(Built {
                    output, warnings, ..
                }) => {
                    self.warnings.add(warnings, Some(&label(&build.name)));
                    built.insert(build.name, output);
                }
                Err(problems) => errors.add(problems, Some(&label(&build.name))),
            }
        }
        built
    }

    /// The build of variant `name` of a host of pieces without a piece and without permutation
    /// bits, which a piece's items are taken against, and what it names, which the piece's builds
    /// of that variant take. `key` names the host; the compiler keeps each build it made.
    fn host_build(
        &mut self,
        host: &MaterialTemplate,
        key: &str,
        name: &str,
    ) -> Result<(VariantOutput, HostNames), BuildError> {
        let id = format!("{key}/{name}");
        if let Some(found) = self.hosts.get(&id) {
            return Ok(found.clone());
        }
        let Some(variant) = host.variants().get(name) else {
            return Err(Problem::general(format!("a host has no variant `{name}`")).into());
        };
        let base = Variant {
            defs: variant.defs.clone(),
            permutations: Vec::new(),
            required: Vec::new(),
            targets: variant.targets.clone(),
        };
        let Some(build) = base.builds(name).into_iter().next() else {
            return Err(
                Problem::general(format!("the host's variant `{name}` has no build")).into(),
            );
        };
        // A host is one of the engine's templates, whose build already fails on any call that a
        // target browser cannot compile, so it has no warnings.
        let built = self
            .variant(key, host.source(), host.pipelines(), &base, &build, None)
            .map_err(BuildError::from_iter)?;
        let found = (built.output, built.host.unwrap_or_default());
        self.hosts.insert(id, found.clone());
        Ok(found)
    }

    /// Builds one build of a variant of an entry shader: checks its source, composes and
    /// validates it, and writes each target. It gives the build's warnings with its output. `host`
    /// says that the build is a piece's build of a host's variant, and what that variant's own
    /// build names.
    fn variant(
        &mut self,
        path: &str,
        source: &str,
        pipelines: &BTreeMap<String, Pipeline>,
        variant: &Variant,
        build: &Build,
        host: Option<&HostNames>,
    ) -> Result<Built, Vec<Problem>> {
        let defs = composed_defs(&build.defs, source);
        // WebGPU has no draw index, so only variants for WebGL2 alone may read `gl_DrawID`. The
        // WGSL builds of the half precision bit load only where the device has `shader-f16`, so
        // they alone compose library modules with their 16-bit floats.
        let capabilities = if variant.targets == [Target::Glsl] {
            WEBGPU_BASELINE.union(Capabilities::DRAW_INDEX)
        } else if variant.targets == [Target::Wgsl] && build.permutation & permutation::HALF != 0 {
            WEBGPU_BASELINE.union(Capabilities::SHADER_FLOAT16)
        } else {
            WEBGPU_BASELINE
        };

        let prepared = self
            .library
            .prepare(&self.preprocessor, path, source, &defs);
        // The library files this build reads, which the cache invalidates the entry on. The first
        // prepared file is the entry itself. The shader compiler that a page loads keeps no cache,
        // so it records none.
        #[cfg(not(target_arch = "wasm32"))]
        let files: Vec<String> = prepared
            .iter()
            .skip(1)
            .filter_map(|prepared| {
                prepared
                    .path
                    .strip_prefix(SHADER_DIR)
                    .and_then(|rest| rest.strip_prefix('/'))
            })
            .map(str::to_owned)
            .collect();
        let views: Vec<View> = prepared.iter().map(View::new).collect();
        fail_on(features::scan(&views))?;
        let mut warnings = features::browser_faults(&views);

        let composer = self
            .composers
            .get(&self.library, capabilities)
            .map_err(|p| vec![p])?;
        // A host of pieces and its pieces' builds name their items from the defs.
        let joined = build.defs.iter().any(|def| def == EFFECT_HOST);
        let named_defs = joined.then(|| defs.clone());
        let mut module = composer
            .make_naga_module(NagaModuleDescriptor {
                source,
                file_path: path,
                shader_defs: defs,
                ..Default::default()
            })
            .map_err(|e| {
                vec![features::composition_problem(
                    &e,
                    composer,
                    &views,
                    &self.library,
                )]
            })?;
        let info = validate(&module, capabilities)?;
        let mut problems = features::check_module(&module, &info, &views);
        problems.extend(missing_entry_points(pipelines, path, &module));
        fail_on(problems)?;

        naga::compact::compact(&mut module, naga::compact::KeepUnused::No);
        let half_items = self.library.half_items(&module);
        if variant.has(Target::Wgsl) {
            warnings.extend(places::problems(&module, path));
        }
        if self.engine {
            fail_on(std::mem::take(&mut warnings))?;
        }
        let built_host = match (host, named_defs) {
            (Some(host), Some(defs)) => {
                let declared = pieces::declared_names(&scan::tokenize(source));
                let naming = Naming::Piece {
                    host,
                    defs: &defs,
                    declared: &declared,
                };
                names::undecorate(&mut module, &self.library, &naming);
                None
            }
            (_, defs) => {
                let plain = names::undecorate(&mut module, &self.library, &Naming::Alone);
                defs.map(|defs| HostNames { plain, defs })
            }
        };
        if joined {
            names::tie_locals_to_functions(&mut module)
                .map_err(|message| vec![Problem::in_file(path, message)])?;
        }
        let mediump = half_items.names(&module);
        let info = validate(&module, capabilities)?;
        let wgsl = if variant.has(Target::Wgsl) {
            let flags = naga::back::wgsl::WriterFlags::empty();
            let written = naga::back::wgsl::write_string(&module, &info, flags).map_err(|e| {
                vec![Problem::in_file(
                    path,
                    format!("naga cannot write WGSL: {e}"),
                )]
            })?;
            Some(WgslOutput {
                source: finish_source(&literals::compact_floats(&written)).into(),
                pipelines: pipelines.clone(),
            })
        } else {
            None
        };
        let glsl = if variant.has(Target::Glsl) {
            // GLSL has no pipeline constants, so each takes its default. WebGL2 reads plain
            // integer vertex attributes as whole numbers itself, which needs no other value.
            let (module, _) = naga::back::pipeline_constants::process_overrides(
                &module,
                &info,
                None,
                &naga::back::PipelineConstants::default(),
            )
            .map_err(|e| {
                vec![Problem::in_file(
                    path,
                    format!("naga cannot give the pipeline constants their defaults: {e}"),
                )]
            })?;
            let programs = pipelines.iter().map(|(name, pipeline)| {
                glsl::write_program(&module, capabilities, name, pipeline, &mediump)
                    .map(|program| (name.clone(), program))
                    .map_err(|message| vec![Problem::in_file(path, message)])
            });
            Some(programs.collect::<Result<BTreeMap<_, _>, _>>()?)
        } else {
            None
        };
        let output = VariantOutput {
            permutation: build.permutation,
            wgsl,
            glsl,
        };
        Ok(Built {
            output,
            warnings,
            host: built_host,
            #[cfg(not(target_arch = "wasm32"))]
            files,
        })
    }
}

/// Fails with the problems, when there are any.
fn fail_on(problems: Vec<Problem>) -> Result<(), Vec<Problem>> {
    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems)
    }
}

/// Problems with pipelines whose entry points the composed module does not define.
fn missing_entry_points(
    pipelines: &BTreeMap<String, Pipeline>,
    path: &str,
    module: &naga::Module,
) -> Vec<Problem> {
    let mut problems = Vec::new();
    for (name, pipeline) in pipelines {
        for (stage, stage_name, entry) in pipeline.stages() {
            if !module
                .entry_points
                .iter()
                .any(|ep| ep.stage == stage && ep.name == entry)
            {
                problems.push(Problem::in_file(
                    path,
                    format!(
                        "pipeline `{name}` names the {stage_name} entry point `{entry}`, which this variant of the shader does not define. Check the pipeline's entry point names, and the shader defs that hide code."
                    ),
                ));
            }
        }
    }
    problems
}

/// Validates a composed module with the given capabilities.
fn validate(module: &naga::Module, capabilities: Capabilities) -> Result<ModuleInfo, Vec<Problem>> {
    Validator::new(ValidationFlags::all(), capabilities)
        .validate(module)
        .map_err(|e| {
            vec![Problem::general(format!(
                "the composed module failed validation after the build rewrote it, which is a bug in the shader build: {e}"
            ))]
        })
}

/// Trims white space at the end of each line and blank lines at the end, and ends the text with one
/// newline.
fn finish_source(source: &str) -> String {
    let mut text = String::with_capacity(source.len());
    for line in source.trim_end().lines() {
        text.push_str(line.trim_end());
        text.push('\n');
    }
    text
}

/// Renders built output as TypeScript modules, by path: the main module at [`OUTPUT_PATH`] and
/// each device module beside it.
pub fn typescript(output: &Output) -> BTreeMap<String, String> {
    typescript::modules(output)
        .into_iter()
        .map(|(name, text)| (format!("{OUTPUT_DIR}/{name}"), text))
        .collect()
}

/// Builds the manifest in `root` and returns the TypeScript modules by path.
pub fn generate(root: &Path) -> Result<BTreeMap<String, String>, BuildError> {
    Ok(typescript(&build(&Inputs::read(root)?)?))
}

/// Whether [`write`] changed any file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Written {
    /// A module was missing or different and now holds the new output, or a device module that
    /// the build no longer makes was deleted.
    Updated,
    /// Every module already held the output.
    Unchanged,
}

/// Device modules in the output `folder` that are not among the build's `modules`, by path.
fn stale_modules(
    root: &Path,
    folder: &str,
    modules: &std::collections::BTreeSet<String>,
) -> Vec<String> {
    let Ok(entries) = fs::read_dir(root.join(folder)) else {
        return Vec::new();
    };
    let mut stale: Vec<String> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| {
            (name.starts_with(typescript::DEVICE_MODULE_PREFIX)
                || name.starts_with(typescript::PARAGRAPHS_MODULE_PREFIX))
                && (name.ends_with(".ts") || name.ends_with(".js"))
        })
        .map(|name| format!("{folder}/{name}"))
        .filter(|path| !modules.contains(path))
        .collect();
    stale.sort();
    stale
}

/// Builds and writes the TypeScript modules that changed, and deletes device modules that the
/// build no longer makes.
pub fn write(root: &Path) -> Result<Written, BuildError> {
    write_cached(root, &Cache::disabled()).map(|(written, _)| written)
}

/// Builds and writes the TypeScript modules, reusing each entry from `cache` when it is unchanged,
/// and deletes device modules that the build no longer makes. It gives whether it wrote a module,
/// and how many entries it compiled and reused.
pub fn write_cached(root: &Path, cache: &Cache) -> Result<(Written, CacheStats), BuildError> {
    write_cached_reporting(root, cache, &|_, _| {})
}

/// [`write_cached`], reporting each compiled variant to `progress`.
pub fn write_cached_reporting(
    root: &Path,
    cache: &Cache,
    progress: Progress<'_>,
) -> Result<(Written, CacheStats), BuildError> {
    write_cached_reporting_inputs(root, OUTPUT_DIR, &Inputs::read(root)?, cache, progress)
}

/// [`write_cached_reporting`] with the inputs already read, so a caller that narrows them builds
/// and writes what it narrowed. The modules go into `folder`, a path relative to `root`.
pub fn write_cached_reporting_inputs(
    root: &Path,
    folder: &str,
    inputs: &Inputs,
    cache: &Cache,
    progress: Progress<'_>,
) -> Result<(Written, CacheStats), BuildError> {
    let (output, stats) = build_with_cache_reporting(inputs, cache, progress)?;
    Ok((write_modules(root, folder, &output)?, stats))
}

/// Writes each module of `output` whose file holds other text, and deletes the device modules that
/// the build no longer makes. Each module is written as soon as it renders and then dropped, so the
/// run never holds the whole set's text, which is several gigabytes.
fn write_modules(root: &Path, folder: &str, output: &Output) -> Result<Written, BuildError> {
    let set = ModuleSet::new(output);
    let paths: std::collections::BTreeSet<String> =
        set.names().map(|name| format!("{folder}/{name}")).collect();
    let mut written = Written::Unchanged;
    for path in stale_modules(root, folder, &paths) {
        fs::remove_file(root.join(&path))
            .map_err(|e| Problem::in_file(&path, format!("cannot delete the file: {e}")))?;
        written = Written::Updated;
    }
    let changes = set.render_each(|name, module| {
        let path = format!("{folder}/{name}");
        let file = root.join(&path);
        if fs::read_to_string(&file).is_ok_and(|current| current == module) {
            return Ok(false);
        }
        file.parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| fs::write(&file, &module))
            .map(|()| true)
            .map_err(|e| Problem::in_file(&path, format!("cannot write the file: {e}")))
    });
    for changed in changes {
        if changed? {
            written = Written::Updated;
        }
    }
    Ok(written)
}
