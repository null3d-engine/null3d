//! The shader build command. It builds every shader variant in the manifest and writes the
//! generated TypeScript modules. `bun run shaders` runs it when the modules are missing or out of
//! date, with a per-entry cache so a change to one shader compiles only that shader.
//!
//! ```text
//! cargo run --profile shader -p null3d-shaders --bin shader-build [-- --root <repository>]
//!     [--cache <folder>] [--stamp <stamp>] [--no-cache] [--entries-shard <i>/<n>]
//! ```
//!
//! `--cache` keeps each entry's compiled output in the folder, under the key that `--stamp` names:
//! the fingerprint of the compiler. A later run reuses an entry when its own source, its manifest
//! table and the library modules it imports are unchanged. `--no-cache`, or setting
//! `NULL3D_NO_SHADER_CACHE=1`, compiles every entry again.
//!
//! `--permutations <file>` builds only the permutation words that the file lists, one hexadecimal
//! word on each line, with `#` starting a comment. A word that a variant cannot make builds
//! nothing there, so one list serves every template. A build with no list builds every word.
//!
//! `--webgpu-only <folder>` builds the variants that WebGPU draws and no other, and writes them into
//! the folder, relative to the root. A native app reads such a set. It names its own folder, so it
//! never takes the place of the web's modules, and it shares the cache with a build of both paths:
//! each reuses what the other compiled for WebGPU.
//!
//! `--entries-shard i/n` compiles only shard `i` of `n`, counted from 0, of the manifest's
//! entries, split by estimated build cost (`ShardPlan::by_build`), into the cache, and writes no
//! module. An entry that costs more than an even share goes to the shards in parts, and the cache
//! keeps each part beside the whole entry's key. An entry keeps its key in a shard: the key reads
//! only the entry's own source, its manifest table and the compiler's stamp, and the narrowed
//! inputs keep the library modules whole. So several machines can each fill the cache with one
//! shard, and a later build that finds every entry, or every part of it, in the cache compiles
//! none.

use std::path::PathBuf;
use std::process::ExitCode;

use null3d_shaders::{
    BuildError, COMMAND, Cache, CacheStats, Inputs, OUTPUT_DIR, Shard, ShardPlan, Written,
};

const USAGE: &str = "usage: shader-build [--root <repository root>] [--cache <folder> [--stamp <stamp>]] [--no-cache] [--entries-shard <i>/<n>] [--permutations <file>] [--webgpu-only <folder>]. --root defaults to the current folder.";

/// The environment variable that turns the cache off, as the Vite plugin's cache names it.
const NO_CACHE_ENV: &str = "NULL3D_NO_SHADER_CACHE";

fn main() -> ExitCode {
    // The default root is the current folder, never a path compiled into this program. The tools
    // identify a compiler by the bytes of this program, so a build path here would give two
    // checkouts of one compiler different bytes, and each would compile every entry again. Every
    // tool passes `--root`, and a direct run from the repository root needs no argument.
    let mut root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut cache_folder: Option<PathBuf> = None;
    let mut stamp = String::new();
    let mut no_cache = cache_off();
    let mut entries_shard: Option<Shard> = None;
    let mut permutations: Option<PathBuf> = None;
    let mut webgpu_only: Option<String> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--root" => match args.next() {
                Some(path) => root = PathBuf::from(path),
                None => return usage("--root needs a folder"),
            },
            "--cache" => match args.next() {
                Some(path) => cache_folder = Some(PathBuf::from(path)),
                None => return usage("--cache needs a folder"),
            },
            "--stamp" => match args.next() {
                Some(value) => stamp = value,
                None => return usage("--stamp needs a value"),
            },
            "--no-cache" => no_cache = true,
            "--permutations" => match args.next() {
                Some(path) => permutations = Some(PathBuf::from(path)),
                None => return usage("--permutations needs a file"),
            },
            "--webgpu-only" => match args
                .next()
                .filter(|folder| !same_folder(folder, OUTPUT_DIR))
            {
                Some(folder) => webgpu_only = Some(folder),
                None => {
                    return usage("--webgpu-only needs a folder other than the web's modules");
                }
            },
            "--entries-shard" => match args.next().as_deref().map(Shard::parse) {
                Some(Some(shard)) => entries_shard = Some(shard),
                _ => {
                    return usage(
                        "--entries-shard needs a shard as <i>/<n>, with i from 0 and below n",
                    );
                }
            },
            "--help" | "-h" => {
                println!("{USAGE}");
                return ExitCode::SUCCESS;
            }
            other => return usage(&format!("unknown argument `{other}`")),
        }
    }

    let cache = match (no_cache, cache_folder) {
        (false, Some(folder)) => Cache::at(&folder, &stamp),
        _ => Cache::disabled(),
    };
    if let Some(shard) = entries_shard {
        if webgpu_only.is_some() {
            return usage("--entries-shard compiles both paths, so it takes no --webgpu-only");
        }
        if !cache.is_on() {
            return usage("--entries-shard fills the cache, so it needs --cache and no --no-cache");
        }
        return build_entries_shard(&root, &cache, shard);
    }

    let mut inputs = match listed_inputs(&root, permutations.as_deref()) {
        Ok(inputs) => inputs,
        Err(problem) => return usage(&problem),
    };
    inputs.webgpu_only = webgpu_only.is_some();
    let folder = webgpu_only.as_deref().unwrap_or(OUTPUT_DIR);
    // The progress line ends before the result is printed, so the result starts on its own line.
    let outcome = {
        let progress = Progress::new();
        null3d_shaders::write_cached_reporting_inputs(
            &root,
            folder,
            &inputs,
            &cache,
            &|done, total| progress.report(done, total),
        )
    };
    match outcome {
        Ok((Written::Updated, stats)) => {
            println!("Wrote the shader modules in {folder}.");
            report(&stats);
        }
        Ok((Written::Unchanged, stats)) => {
            println!("The shader modules in {folder} were already up to date.");
            report(&stats);
        }
        Err(error) => return failed(&error),
    }
    ExitCode::SUCCESS
}

/// True when `folder` names the same place as `other`, both relative to the root, whatever `.` or
/// doubled separators it holds.
fn same_folder(folder: &str, other: &str) -> bool {
    std::path::Path::new(folder)
        .components()
        .filter(|part| !matches!(part, std::path::Component::CurDir))
        .eq(std::path::Path::new(other).components())
}

/// The build's inputs, with the words that `file` lists when it names one: one hexadecimal word on
/// each line, with `#` starting a comment.
fn listed_inputs(root: &std::path::Path, file: Option<&std::path::Path>) -> Result<Inputs, String> {
    let mut inputs = Inputs::read(root).map_err(|error| format!("{error}"))?;
    let Some(file) = file else { return Ok(inputs) };
    let text = std::fs::read_to_string(file)
        .map_err(|e| format!("cannot read {}: {e}", file.display()))?;
    for (line, raw) in text.lines().enumerate() {
        let word = raw.split('#').next().unwrap_or("").trim();
        if word.is_empty() {
            continue;
        }
        let value = word
            .strip_prefix("0x")
            .or_else(|| word.strip_prefix("0X"))
            .map(|hex| u32::from_str_radix(hex, 16))
            .unwrap_or_else(|| word.parse::<u32>());
        match value {
            Ok(value) => {
                inputs.only.insert(value);
            }
            Err(_) => {
                return Err(format!(
                    "{} line {}: `{word}` is not a permutation word",
                    file.display(),
                    line + 1
                ));
            }
        }
    }
    if inputs.only.is_empty() {
        return Err(format!("{} lists no permutation word", file.display()));
    }
    Ok(inputs)
}

/// Compiles the entries of one shard into the cache, and writes no module.
fn build_entries_shard(root: &std::path::Path, cache: &Cache, shard: Shard) -> ExitCode {
    let outcome = Inputs::read(root).and_then(|inputs| {
        let plan = ShardPlan::by_build(&inputs, shard.count)?;
        print!("This run fills the cache with shard {shard} of the shader entries.\n{plan}");
        let progress = Progress::new();
        null3d_shaders::build_with_cache_reporting(
            &plan.inputs(&inputs, shard.index),
            cache,
            &|done, total| progress.report(done, total),
        )
        .map(|(_, stats)| stats)
    });
    match outcome {
        Ok(stats) => {
            println!("Stored shard {shard} of the shader entries in the cache.");
            report(&stats);
            ExitCode::SUCCESS
        }
        Err(error) => failed(&error),
    }
}

/// Prints the build's problems, and how to run it again once they are fixed.
fn failed(error: &BuildError) -> ExitCode {
    eprintln!("{error}\n");
    eprintln!(
        "The shader build failed with {} problem(s). Fix them, then run `{COMMAND}` again.",
        error.problems.len()
    );
    ExitCode::FAILURE
}

/// Shows how much of the build is done, on standard error, so the report on standard output stays
/// clean. A terminal gets one line that it rewrites, at each whole percent. Any other stream gets
/// a line at each tenth, so a build log shows steady progress without flooding.
struct Progress {
    started: std::time::Instant,
    /// The highest percent already shown; the lock is what keeps two workers' lines apart.
    shown: std::sync::Mutex<usize>,
    terminal: bool,
}

impl Progress {
    #[allow(clippy::disallowed_methods)] // The build command runs natively and never in a page.
    fn new() -> Self {
        use std::io::IsTerminal;
        Self {
            started: std::time::Instant::now(),
            shown: std::sync::Mutex::new(0),
            terminal: std::io::stderr().is_terminal(),
        }
    }

    fn report(&self, done: usize, total: usize) {
        if total == 0 {
            return;
        }
        let percent = done * 100 / total;
        let step = if self.terminal { 1 } else { 10 };
        let Ok(mut shown) = self.shown.lock() else {
            return;
        };
        if percent < *shown + step && done < total {
            return;
        }
        *shown = percent;
        let seconds = self.started.elapsed().as_secs();
        if self.terminal {
            // The trailing spaces clear the digits of a longer earlier line.
            eprint!("\rBuilding shaders: {percent:3}% ({done} of {total}, {seconds}s)   ");
        } else {
            eprintln!("Building shaders: {percent}% ({done} of {total}, {seconds}s)");
        }
    }
}

impl Drop for Progress {
    fn drop(&mut self) {
        if self.terminal && *self.shown.lock().unwrap_or_else(|e| e.into_inner()) > 0 {
            eprintln!();
        }
    }
}

/// True when the environment turns the cache off, as `NULL3D_NO_SHADER_CACHE=1` asks.
fn cache_off() -> bool {
    std::env::var_os(NO_CACHE_ENV).is_some_and(|value| value == "1")
}

/// Prints how many entries the run compiled and how many it reused. A run with the cache off
/// reuses none, and says so.
fn report(stats: &CacheStats) {
    println!(
        "The shader build compiled {} entries and reused {}.",
        stats.compiled, stats.reused
    );
    report_peak_memory();
}

/// Prints the most memory the build held at once, where the system reports it, so that a CI log
/// shows how close the build came to its machine's limit before a build runs out (D-235).
fn report_peak_memory() {
    #[cfg(target_os = "linux")]
    if let Some(kib) = std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            status.lines().find_map(|line| {
                let kib = line.strip_prefix("VmHWM:")?.trim().strip_suffix("kB")?;
                kib.trim().parse::<u64>().ok()
            })
        })
    {
        let gigabytes = kib as f64 * 1024.0 / 1e9;
        println!("The shader build held at most {gigabytes:.1} GB of memory at once.");
    }
}

fn usage(problem: &str) -> ExitCode {
    eprintln!("shader-build: {problem}\n{USAGE}");
    ExitCode::from(2)
}
