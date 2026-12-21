//! The WGSL library: the engine's modules in the `lib` folder, the modules that a project shares
//! between its own shaders, the composers that import them, and the source files each variant uses,
//! prepared for the checks.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use indexmap::IndexMap;
use naga::Handle;
use naga::valid::Capabilities;
use naga_oil::compose::comment_strip_iter::CommentReplaceExt;
use naga_oil::compose::parse_imports::parse_imports;
use naga_oil::compose::preprocess::Preprocessor;
use naga_oil::compose::{
    ComposableModuleDescriptor, Composer, ShaderDefValue, get_preprocessor_data,
};
use serde::Deserialize;

use crate::position::{Position, locate};
use crate::scan::{Kind, Token, tokenize};
use crate::{Problem, composition, features, half, pieces, shader_path};

/// The folder of library modules, inside the shader folder.
const LIBRARY_FOLDER: &str = "lib/";

/// The prefix of every import path of the engine's library, which no project module may take.
const IMPORT_PREFIX: &str = "null3d::";

/// The line that gives a module its import path, as messages show it.
const IMPORT_PATH_LINE: &str = "#define_import_path";

/// A module that a project shares between its own shaders: WGSL that starts with
/// `#define_import_path`, which the project's other WGSL imports as it imports the engine's
/// library.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ModuleSource {
    /// The file the module comes from, as messages name it.
    pub path: String,
    /// The WGSL source.
    pub source: String,
}

/// True when a file, relative to the shader folder, is a library module.
pub(crate) fn is_library_file(file: &str) -> bool {
    file.starts_with(LIBRARY_FOLDER)
}

/// True when `text` names `name`, as `null3d::math` in `#import null3d::math`. A longer name that
/// starts with `name`, such as `null3d::math_extra` against `null3d::math`, does not count.
#[cfg(not(target_arch = "wasm32"))]
fn names(text: &str, name: &str) -> bool {
    let mut rest = text;
    while let Some(at) = rest.find(name) {
        let after = &rest[at + name.len()..];
        if !after.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_') {
            return true;
        }
        rest = after;
    }
    false
}

/// One library module.
pub(crate) struct LibraryModule {
    /// The import path, such as `null3d::math`.
    pub name: String,
    /// The file relative to the shader folder, such as `lib/math.wgsl`.
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub file: String,
    /// The display path of the file.
    pub path: String,
    /// The source text.
    pub source: String,
    /// The suffix the composer adds to the names this module declares.
    pub decoration: String,
    /// True when the module does its math in 16-bit floats. Builds without `shader-f16` get it
    /// widened to 32-bit floats, and on WebGL2 its functions run at `mediump`.
    pub half: bool,
    /// For a module of the project, a hash of its text and of the modules it imports, which starts
    /// the prefix of its items' names in the pieces of effects. `None` for a module of the engine.
    pub prefix: Option<String>,
    /// The shader defs that the module's text, or the text of a module that it imports, tests or
    /// writes into its code. Their values choose the bodies of its functions.
    pub tested: BTreeSet<String>,
}

/// A module that waits for its place in the library, and the import paths that its code uses.
struct Pending {
    module: LibraryModule,
    imports: Vec<String>,
}

/// What the composer reads of a module before it builds it: the import path that the module
/// declares, the import paths that its code uses, and the shader defs that its own text tests.
struct Header {
    name: Option<String>,
    imports: Vec<String>,
    tested: BTreeSet<String>,
}

impl Header {
    /// Reads the header of the module at `path`, or gives the problem that stops the composer, at
    /// its place in the file.
    fn read(preprocessor: &Preprocessor, path: &str, source: &str) -> Result<Self, Problem> {
        match preprocessor.get_preprocessor_metadata(source, false) {
            Ok(metadata) => Ok(Self {
                name: metadata.name,
                imports: get_preprocessor_data(source)
                    .1
                    .into_iter()
                    .map(|import| import.import)
                    .collect(),
                tested: metadata.effective_defs.into_iter().collect(),
            }),
            Err(e) => Err(Problem::at(
                path,
                composition::offset(&e, 0, source).map(|at| locate(source, source, at)),
                format!("the shader composer cannot read this module: {e}"),
            )),
        }
    }

    /// The module that waits for its place in the library under the import path `name`. A module
    /// of the project takes a prefix in the pieces of effects, and does its math in 32-bit floats.
    fn into_pending(
        self,
        name: String,
        file: &str,
        path: &str,
        source: &str,
        project: bool,
    ) -> Pending {
        Pending {
            imports: self.imports,
            module: LibraryModule {
                decoration: Composer::decorated_name(Some(&name), ""),
                name,
                file: file.to_owned(),
                path: path.to_owned(),
                source: source.to_owned(),
                half: !project && half::enables_f16(source),
                prefix: project.then(String::new),
                tested: self.tested,
            },
        }
    }
}

/// The library modules, each after the modules it imports: the engine's, then the project's.
pub(crate) struct Library {
    modules: Vec<LibraryModule>,
    /// How many of the modules are the engine's.
    engine: usize,
    /// The project's modules as the last request gave them.
    project: Vec<ModuleSource>,
    /// The names that two or more of the engine's modules declare.
    shared: HashSet<String>,
}

impl Library {
    /// Loads the modules in the `lib` folder, checks them, and orders them so each follows its
    /// imports, as the composer requires.
    pub fn load(files: &BTreeMap<String, String>) -> Result<Self, Vec<Problem>> {
        let mut problems = Vec::new();
        let mut pending = Vec::new();
        let preprocessor = Preprocessor::default();
        for (file, source) in files {
            let Some(file_name) = file.strip_prefix(LIBRARY_FOLDER) else {
                continue;
            };
            let path = shader_path(file);
            let stem = file_name.trim_end_matches(".wgsl");
            if stem.contains('/') {
                problems.push(Problem::in_file(
                    &path,
                    "library modules live directly in the lib folder. Move the file there, and name it after its import path.",
                ));
                continue;
            }
            problems.extend(features::check_directive_placement(&path, source));
            let expected = format!("{IMPORT_PREFIX}{stem}");
            let header = match Header::read(&preprocessor, &path, source) {
                Ok(header) => header,
                Err(problem) => {
                    problems.push(problem);
                    continue;
                }
            };
            if header.name.as_deref() != Some(expected.as_str()) {
                problems.push(Problem::in_file(
                    &path,
                    format!(
                        "a library module's import path must match its file name. Start the file with `#define_import_path {expected}`, below any `enable` or `requires` lines."
                    ),
                ));
                continue;
            }
            pending.push(header.into_pending(expected, file, &path, source, false));
        }
        if !problems.is_empty() {
            return Err(problems);
        }
        let mut declared: HashMap<&str, usize> = HashMap::new();
        for Pending { module, .. } in &pending {
            for name in pieces::declared_names(&tokenize(&module.source)) {
                *declared.entry(name).or_default() += 1;
            }
        }
        let shared = declared.into_iter().filter(|&(_, count)| count > 1);
        let mut library = Self {
            modules: Vec::with_capacity(pending.len()),
            engine: pending.len(),
            project: Vec::new(),
            shared: shared.map(|(name, _)| name.to_owned()).collect(),
        };
        library.add(pending)?;
        Ok(library)
    }

    /// True when two or more of the engine's modules declare `name`.
    pub fn shares(&self, name: &str) -> bool {
        self.shared.contains(name)
    }

    /// True when `sources` are the project's modules that the library holds.
    pub fn holds(&self, sources: &[ModuleSource]) -> bool {
        self.project == sources
    }

    /// The modules of the project, each after the modules it imports.
    fn project_modules(&self) -> &[LibraryModule] {
        &self.modules[self.engine..]
    }

    /// The import paths of the project's modules, in the order that the project gave them.
    pub fn project_names(&self) -> Vec<String> {
        let name = |source: &ModuleSource| {
            let mut modules = self.project_modules().iter();
            modules.find(|module| module.path == source.path)
        };
        let modules = self.project.iter().filter_map(name);
        modules.map(|module| module.name.clone()).collect()
    }

    /// Puts `sources` in place of the project's modules: checks them, and orders them after the
    /// engine's. The library holds no project module when one of them has a problem.
    pub fn set_project(&mut self, sources: &[ModuleSource]) -> Result<(), Vec<Problem>> {
        self.modules.truncate(self.engine);
        self.project.clear();
        let pending = read_project(sources)?;
        if let Err(problems) = self.add(pending) {
            self.modules.truncate(self.engine);
            return Err(problems);
        }
        self.project.extend_from_slice(sources);
        Ok(())
    }

    /// Adds modules, each after the modules it imports, as the composer requires.
    fn add(&mut self, mut pending: Vec<Pending>) -> Result<(), Vec<Problem>> {
        let mut problems = Vec::new();
        for Pending { module, imports } in &pending {
            for import in imports {
                let known = pending.iter().any(|other| other.module.name == *import)
                    || self.modules.iter().any(|other| other.name == *import);
                if !known {
                    problems.push(Problem::at(
                        &module.path,
                        Some(import_position(&module.source, import)),
                        unknown_import(import, module.prefix.is_none()),
                    ));
                }
            }
        }
        if !problems.is_empty() {
            return Err(problems);
        }
        while !pending.is_empty() {
            let ready = pending.iter().position(|next| {
                next.imports
                    .iter()
                    .all(|import| self.modules.iter().any(|m| m.name == *import))
            });
            let Some(index) = ready else {
                return Err(vec![cycle_problem(&pending)]);
            };
            let Pending {
                mut module,
                imports,
            } = pending.remove(index);
            // The text of the modules that this one imports, and the defs that they test, decide
            // what its functions do.
            let imported: Vec<&LibraryModule> = imports
                .iter()
                .filter_map(|import| self.modules.iter().find(|m| m.name == *import))
                .collect();
            for other in &imported {
                module.tested.extend(other.tested.iter().cloned());
            }
            if module.prefix.is_some() {
                let mut hashed = module.source.clone();
                hashed.extend(imported.iter().filter_map(|other| other.prefix.as_deref()));
                module.prefix = Some(pieces::prefix_of(&hashed));
            }
            self.modules.push(module);
        }
        Ok(())
    }

    /// The prefixes of every module of the project, which the hash of an effect that imports them
    /// covers with its own text.
    pub fn piece_prefixes(&self) -> String {
        let prefixes = self.project_modules().iter();
        prefixes.filter_map(|m| m.prefix.as_deref()).collect()
    }

    /// The modules, each after the modules it imports.
    pub fn modules(&self) -> &[LibraryModule] {
        &self.modules
    }

    /// The files of the library modules that `source` imports, directly or through the modules it
    /// imports, sorted and without duplicates. A module counts when the text names its import
    /// path, such as `null3d::math`, which every `#import` line does. The scan over-approximates:
    /// a module the text names but does not use only invalidates more than it must, which keeps
    /// the cache safe.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn imported_files(&self, source: &str) -> Vec<String> {
        let mut used: BTreeSet<String> = BTreeSet::new();
        let mut queue = vec![source];
        while let Some(text) = queue.pop() {
            for module in &self.modules {
                if used.contains(&module.file) || !names(text, &module.name) {
                    continue;
                }
                used.insert(module.file.clone());
                queue.push(&module.source);
            }
        }
        used.into_iter().collect()
    }

    /// The source text of the module at a display path.
    pub fn source(&self, path: &str) -> Option<&str> {
        self.modules
            .iter()
            .find(|m| m.path == path)
            .map(|m| m.source.as_str())
    }

    /// The functions and constants of a composed module that half precision modules declare, by
    /// the names that the composer decorated.
    pub fn half_items(&self, module: &naga::Module) -> HalfItems {
        let half: Vec<&str> = self
            .modules
            .iter()
            .filter(|m| m.half)
            .map(|m| m.decoration.as_str())
            .collect();
        let from_half = |name: &Option<String>| {
            name.as_deref()
                .is_some_and(|name| half.iter().any(|d| name.ends_with(d)))
        };
        HalfItems {
            functions: module
                .functions
                .iter()
                .filter(|(_, f)| from_half(&f.name))
                .map(|(handle, _)| handle)
                .collect(),
            constants: module
                .constants
                .iter()
                .filter(|(_, c)| from_half(&c.name))
                .map(|(handle, _)| handle)
                .collect(),
        }
    }

    /// A composer that validates with the given capabilities and knows every library module. A
    /// composer without `shader-f16` gets each half precision module with 32-bit floats.
    fn composer(&self, capabilities: Capabilities) -> Result<Composer, Problem> {
        let mut composer = Composer::default().with_capabilities(capabilities);
        let f16 = capabilities.contains(Capabilities::SHADER_FLOAT16);
        self.compose(&self.modules, &mut composer, f16)?;
        Ok(composer)
    }

    /// Adds `modules` to a composer, which holds the modules that they import already.
    fn compose(
        &self,
        modules: &[LibraryModule],
        composer: &mut Composer,
        f16: bool,
    ) -> Result<(), Problem> {
        for module in modules {
            let widened = (module.half && !f16).then(|| half::widened(&module.source));
            let added = composer
                .add_composable_module(ComposableModuleDescriptor {
                    source: widened.as_deref().unwrap_or(&module.source),
                    file_path: &module.path,
                    ..Default::default()
                })
                .map(|_| ());
            if let Err(e) = added {
                let found = composition::describe(&e, composer, &[], self);
                return Err(Problem::at(&found.path, found.position, found.message));
            }
        }
        Ok(())
    }

    /// The files one variant uses, as the variant sees them: the entry shader first, then each
    /// library module that the variant's code refers to. `defs` are the shader defs that the
    /// composer gives every file of the build ([`composed_defs`]). The composer's preprocessor
    /// applies them and keeps every line in place, so places found here map back to the files.
    /// A file that the preprocessor rejects has no text here: composition then fails on it with a
    /// message that shows the place.
    pub fn prepare<'a>(
        &'a self,
        preprocessor: &Preprocessor,
        path: &'a str,
        source: &'a str,
        defs: &HashMap<String, ShaderDefValue>,
    ) -> Vec<Prepared<'a>> {
        let mut queue: Vec<(&str, &str, &str, bool)> = vec![(path, "", source, false)];
        let mut queued = vec![false; self.modules.len()];
        let mut prepared = Vec::new();
        let mut next = 0;
        while let Some(&(path, decoration, source, engine)) = queue.get(next) {
            next += 1;
            let text = preprocessor
                .preprocess(source, defs)
                .map(|output| output.preprocessed_source)
                .unwrap_or_default();
            for (index, module) in self.modules.iter().enumerate() {
                if !queued[index] && text.contains(&module.decoration) {
                    queued[index] = true;
                    let engine = index < self.engine;
                    queue.push((&module.path, &module.decoration, &module.source, engine));
                }
            }
            prepared.push(Prepared {
                path,
                decoration,
                source,
                text,
                engine,
            });
        }
        prepared
    }

    /// Writes each decorated name in `text` as shaders write it, such as `null3d::math::square`.
    pub fn undecorate(&self, text: &str) -> String {
        let mut text = text.to_owned();
        for module in &self.modules {
            let mut out = String::with_capacity(text.len());
            let mut rest = text.as_str();
            while let Some(at) = rest.find(&module.decoration) {
                let item = rest[..at]
                    .trim_end_matches(|c: char| c == '_' || c.is_alphanumeric())
                    .len();
                out.push_str(&rest[..item]);
                out.push_str(&module.name);
                out.push_str("::");
                out.push_str(&rest[item..at]);
                rest = &rest[at + module.decoration.len()..];
            }
            out.push_str(rest);
            text = out;
        }
        text
    }
}

/// The shader defs that the composer gives every file of a build: the build's own `defs`, and the
/// values that the entry shader's `#define` lines set.
pub(crate) fn composed_defs(defs: &[String], source: &str) -> HashMap<String, ShaderDefValue> {
    let mut composed: HashMap<String, ShaderDefValue> = defs
        .iter()
        .map(|def| (def.clone(), ShaderDefValue::Bool(true)))
        .collect();
    composed.extend(get_preprocessor_data(source).2);
    composed
}

/// The functions and constants of a composed module that half precision modules declare.
pub(crate) struct HalfItems {
    functions: Vec<Handle<naga::Function>>,
    constants: Vec<Handle<naga::Constant>>,
}

impl HalfItems {
    /// The items' names in the module, after a rename such as the one that takes off the
    /// composer's decorations.
    pub fn names(&self, module: &naga::Module) -> Vec<String> {
        let functions = self.functions.iter().map(|&h| &module.functions[h].name);
        let constants = self.constants.iter().map(|&h| &module.constants[h].name);
        functions.chain(constants).flatten().cloned().collect()
    }
}

/// One file as a variant sees it.
pub(crate) struct Prepared<'a> {
    /// The display path.
    pub path: &'a str,
    /// The composer's suffix for names the file declares; empty for the entry shader.
    pub decoration: &'a str,
    /// The file's text.
    pub source: &'a str,
    /// The preprocessed text, with imported names replaced by decorated names.
    pub text: String,
    /// True for a module of the engine's library.
    pub engine: bool,
}

/// A prepared file and its tokens.
pub(crate) struct View<'a> {
    pub path: &'a str,
    pub decoration: &'a str,
    pub source: &'a str,
    text: &'a str,
    pub tokens: Vec<Token<'a>>,
    /// True for a module of the engine's library.
    pub engine: bool,
}

impl<'a> View<'a> {
    pub fn new(prepared: &'a Prepared<'a>) -> Self {
        Self {
            path: prepared.path,
            decoration: prepared.decoration,
            source: prepared.source,
            text: &prepared.text,
            tokens: tokenize(&prepared.text),
            engine: prepared.engine,
        }
    }

    /// The place in the file of the token at `index`.
    pub fn position(&self, index: usize) -> Position {
        locate(self.source, self.text, self.tokens[index].start)
    }
}

/// The file that declares an item of the composed module, and the item's name there. `views` are
/// the files of one variant, from [`Library::prepare`], so the entry shader comes first and each
/// library module after it. Names from a library module end with that module's decoration; other
/// names belong to the entry shader.
pub(crate) fn owner<'v, 'a>(views: &'v [View<'a>], name: &'v str) -> (&'v View<'a>, &'v str) {
    views
        .iter()
        .skip(1)
        .find_map(|view| name.strip_suffix(view.decoration).map(|item| (view, item)))
        .unwrap_or((&views[0], name))
}

/// One `#import` statement, as the composer's preprocessor reads it.
pub(crate) struct ImportStatement {
    /// Its bytes in the source: from the start of its first line to the end of the line that
    /// closes its braces.
    pub range: std::ops::Range<usize>,
    /// Each name that the statement binds, with the path of each item or module that it stands
    /// for. The preprocessor puts the item in place of each later use of the name.
    pub names: Vec<(String, Vec<String>)>,
}

/// The `#import` statements of `source`, as the composer's preprocessor reads them: with the
/// comments taken out, each line that starts with `#` and `import` after any white space, to the
/// line that closes its braces. A statement in each branch of a conditional block counts. A
/// statement that the preprocessor cannot read binds no names here: the build then fails on it
/// with the preprocessor's own message.
pub(crate) fn import_statements(source: &str) -> Vec<ImportStatement> {
    let start = |line: &str| line.as_ptr() as usize - source.as_ptr() as usize;
    let mut lines = source.lines();
    let mut lines = lines.replace_comments().zip(source.lines()).peekable();
    let mut statements = Vec::new();
    while let Some((mut line, first)) = lines.next() {
        if !is_import(&line) {
            continue;
        }
        let mut text = String::new();
        let mut last = first;
        let mut open = 0usize;
        loop {
            open += line.matches('{').count();
            open = open.saturating_sub(line.matches('}').count());
            text.push_str(&line);
            text.push('\n');
            match lines.next_if(|_| open > 0) {
                Some((next, original)) => (line, last) = (next, original),
                None => break,
            }
        }
        let mut names = IndexMap::new();
        let _ = parse_imports(&text, &mut names);
        statements.push(ImportStatement {
            range: start(first)..start(last) + last.len(),
            names: names.into_iter().collect(),
        });
    }
    statements
}

/// What the build of a user's WGSL adds to it: WGSL after its lines or in them, such as the
/// loader of its uniforms, the bindings of its textures, or the glue and the hook's call of an
/// effect's piece. The preprocessor puts an imported item in place of each later use of its name,
/// in the added WGSL too, so no `#import` line of the user's WGSL can bind a name that the added
/// WGSL declares or reads at module scope.
pub(crate) struct Added<'a> {
    /// The added WGSL that shares the names of the user's WGSL: an item that the user's WGSL
    /// declares under a name that this WGSL declares takes its place. It holds none of the text
    /// that the build copies from the user's lines, whose names are the user's own.
    pub shared: String,
    /// The added WGSL that has names of its own, which only an import reaches.
    pub apart: &'a str,
    /// The templates' items that the added WGSL uses, which an item of the user's WGSL under the
    /// same name would take the place of.
    pub host_items: &'a [&'a str],
    /// The user's WGSL as messages name it, with its article.
    pub what: &'a str,
}

impl Added<'_> {
    /// A problem for each name of the user's WGSL at `path`, `source`, that would take the place
    /// of a name of the added WGSL: a declaration that `own`, the WGSL that the build uses for the
    /// user's lines, keeps, of a name that the added WGSL declares or a template's item that it
    /// uses, and each name that an `#import` line binds where the added WGSL declares or reads it
    /// at module scope, or where it is the letters of a number of the added WGSL. A module of the
    /// project that declares an imported item under that name gets a problem at its own line too.
    pub fn clashes(
        &self,
        path: &str,
        source: &str,
        own: &str,
        modules: &[LibraryModule],
    ) -> Vec<Problem> {
        let what = self.what;
        let shared = tokenize(&self.shared);
        let apart = tokenize(self.apart);
        let used: HashSet<&str> = module_scope_names(&shared)
            .into_iter()
            .chain(module_scope_names(&apart))
            .collect();
        // Each name that the preprocessor reads in a number of the added WGSL, with the first
        // number that holds it.
        let mut numbers: HashMap<&str, &str> = HashMap::new();
        for number in shared
            .iter()
            .chain(&apart)
            .filter(|t| t.kind == Kind::Number)
        {
            for name in number_names(number.text) {
                numbers.entry(name).or_insert(number.text);
            }
        }
        let mut taken = pieces::declared_names(&shared);
        taken.extend(
            self.host_items
                .iter()
                .copied()
                .filter(|name| used.contains(name)),
        );
        let kept = pieces::declared_names(&tokenize(own));
        let tokens = tokenize(source);
        let at = |source: &str, offset: usize| Some(locate(source, source, offset));
        let mut problems: Vec<Problem> = pieces::declarations(&tokens)
            .filter(|name| taken.contains(name.text) && kept.contains(name.text))
            .map(|name| {
                Problem::at(
                    path,
                    at(source, name.start),
                    format!(
                        "the build adds WGSL that uses the name `{}` to {what}, so the WGSL cannot declare that name. Give the item another name.",
                        name.text
                    ),
                )
            })
            .collect();
        for statement in import_statements(source) {
            for (name, paths) in &statement.names {
                let why = if used.contains(name.as_str()) {
                    format!("the build adds WGSL that uses the name `{name}` to {what}")
                } else if let Some(number) = numbers.get(name.as_str()) {
                    format!(
                        "the build adds WGSL with the number `{number}` to {what}, and an import also reads the `{name}` of a number as a name"
                    )
                } else {
                    continue;
                };
                let bound = tokens
                    .iter()
                    .rfind(|token| token.text == name && statement.range.contains(&token.start))
                    .map_or(statement.range.start, |token| token.start);
                problems.push(Problem::at(
                    path,
                    at(source, bound),
                    format!(
                        "{why}, so an `#import` line cannot bind that name. Import the item under another name with `as`, or import its module and call the item by the module's name."
                    ),
                ));
                problems.extend(
                    paths
                        .iter()
                        .filter_map(|item| module_clash(modules, item, name, path, &why)),
                );
            }
        }
        problems
    }
}

/// The problem at the line of the project's module that declares the item at `path`, which the
/// WGSL at `importer` imports under the item's own name, `name`, where the WGSL that the build
/// adds reads that name for the reason `why`. `None` for an item of an engine module, or one that
/// takes another name.
fn module_clash(
    modules: &[LibraryModule],
    path: &str,
    name: &str,
    importer: &str,
    why: &str,
) -> Option<Problem> {
    let (import, item) = path.rsplit_once("::").filter(|&(_, item)| item == name)?;
    let module = modules
        .iter()
        .find(|module| module.prefix.is_some() && module.name == import)?;
    let tokens = tokenize(&module.source);
    let declared = pieces::declarations(&tokens).find(|token| token.text == item)?;
    Some(Problem::at(
        &module.path,
        Some(locate(&module.source, &module.source, declared.start)),
        format!(
            "`{importer}` imports `{name}` from this module, and {why}. Give the item another name."
        ),
    ))
}

/// The names that `tokens` declare or read at module scope, which an `#import` line before them
/// puts an imported item in place of. The preprocessor leaves a field after `.`, an attribute
/// after `@` and a part of a path after `::` as they are. It gives a parameter or a local of a
/// function the item's name together with each use of it, so where such a name is in scope it
/// stays the function's own. A member that a struct declares is no item either. Each function at
/// module scope starts outside all parentheses, so the parts of calls that the build puts into
/// texture functions, which open or close parentheses alone, leave its parameters as they are.
fn module_scope_names<'a>(tokens: &[Token<'a>]) -> HashSet<&'a str> {
    let mut names = HashSet::new();
    // The names that each open block of a function's body declares: the function's parameters for
    // its outer block, then the locals so far.
    let mut scopes: Vec<Vec<&str>> = Vec::new();
    // The parameters of a function, from its `fn` to the brace that opens its body.
    let mut head: Option<Vec<&str>> = None;
    let mut parentheses = 0usize;
    let mut in_struct = false;
    // True from a `let`, `var` or `const` in a function's body to the name that it declares.
    let mut declares = false;
    for (index, token) in tokens.iter().enumerate() {
        match token.text {
            "fn" if scopes.is_empty() => {
                head = Some(Vec::new());
                parentheses = 0;
                continue;
            }
            "let" | "var" | "const" if !scopes.is_empty() => {
                declares = true;
                continue;
            }
            "(" => parentheses += 1,
            ")" => parentheses = parentheses.saturating_sub(1),
            "{" => match head.take() {
                Some(parameters) => scopes.push(parameters),
                None if scopes.is_empty() => in_struct = true,
                None => scopes.push(Vec::new()),
            },
            // A brace that closes no block of a function's body closes a struct's body.
            "}" if scopes.pop().is_none() => in_struct = false,
            _ => {}
        }
        if token.kind != Kind::Ident {
            continue;
        }
        let before = index.checked_sub(1).map(|i| tokens[i].text);
        let typed = tokens.get(index + 1).is_some_and(|next| next.text == ":");
        if matches!(before, Some("." | "@" | "::")) || (in_struct && typed) {
            continue;
        }
        if let Some(parameters) = &mut head
            && parentheses == 1
            && typed
        {
            parameters.push(token.text);
            continue;
        }
        if declares {
            // `var<function>` names its address space before its name.
            if before != Some("<") {
                declares = false;
                if let Some(scope) = scopes.last_mut() {
                    scope.push(token.text);
                }
            }
            continue;
        }
        if !scopes.iter().flatten().any(|local| *local == token.text) {
            names.insert(token.text);
        }
    }
    names
}

/// The names that the preprocessor reads in the number `text`, in every scope: each run of
/// letters, digits and underscores from a letter, such as the `u` of `0u` or the `x1F` of `0x1F`,
/// but for one right after a `.`, where it reads no name.
fn number_names(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut names = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if !bytes[at].is_ascii_alphabetic() {
            at += 1;
            continue;
        }
        let start = at;
        while at < bytes.len() && (bytes[at].is_ascii_alphanumeric() || bytes[at] == b'_') {
            at += 1;
        }
        if start == 0 || bytes[start - 1] != b'.' {
            names.push(&text[start..at]);
        }
    }
    names
}

/// True when the preprocessor reads `line`, with its comments taken out, as the start of an
/// `#import` statement.
fn is_import(line: &str) -> bool {
    let directive = line.trim_start().strip_prefix('#').map(str::trim_start);
    directive
        .and_then(|rest| rest.strip_prefix("import"))
        .is_some_and(|rest| rest.starts_with(char::is_whitespace))
}

/// The place in `source` where its `#import` statements name the module `import`: the last part of
/// the module's path, which may sit alone inside the braces of a path that several modules share.
fn import_position(source: &str, import: &str) -> Position {
    let tokens = tokenize(source);
    let statements = import_statements(source);
    let last = import.rsplit("::").next().unwrap_or(import);
    let at = tokens
        .windows(2)
        .find(|pair| {
            matches!(pair[0].text, "::" | "{" | "," | "import")
                && pair[1].kind == Kind::Ident
                && pair[1].text == last
                && statements
                    .iter()
                    .any(|statement| statement.range.contains(&pair[1].start))
        })
        .map_or(0, |pair| pair[1].start);
    locate(source, source, at)
}

/// What to say of an import path that no module declares, in a file of the engine's shaders when
/// `engine` is true. A project that lists no modules and the check of an add-on give the compiler
/// the same request, so the message for other files speaks to both.
pub(crate) fn unknown_import(import: &str, engine: bool) -> String {
    if engine {
        format!(
            "no module has the import path `{import}`: no file in the lib folder declares it. Check the path, or add the module to the lib folder."
        )
    } else {
        format!(
            "no module has the import path `{import}`. The engine's library has no module of that name, and no file in the Vite plugin's `shaders.modules` option declares it. Check the path. To share a module of your project, add its file to that option. The WGSL of an add-on can import only the engine's library."
        )
    }
}

/// The problem of modules that import each other in a circle, at the import that the first of them
/// closes it with. Each of `pending` waits for another one, so a walk along their imports meets a
/// module again.
fn cycle_problem(pending: &[Pending]) -> Problem {
    let waits_for = |from: &Pending| {
        pending
            .iter()
            .position(|other| from.imports.contains(&other.module.name))
            .unwrap_or(0)
    };
    let mut walked = vec![0];
    let start = loop {
        let next = waits_for(&pending[walked[walked.len() - 1]]);
        if let Some(start) = walked.iter().position(|&index| index == next) {
            break start;
        }
        walked.push(next);
    };
    let cycle = &walked[start..];
    let first = &pending[cycle[0]].module;
    let next = &pending[cycle[1 % cycle.len()]].module;
    let names = cycle.iter().chain(&cycle[..1]);
    let names: Vec<&str> = names.map(|&i| pending[i].module.name.as_str()).collect();
    Problem::at(
        &first.path,
        Some(import_position(&first.source, &next.name)),
        format!(
            "modules import each other in a cycle: {}. Move the shared code into a module that none of them imports.",
            names.join(" -> ")
        ),
    )
}

/// True for an import path: names joined by `::`.
fn is_import_path(name: &str) -> bool {
    name.split("::").all(|part| {
        part.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// The module-scope variables of `tokens`, each given by the token of its name and its address
/// space: `None` where the `var` names none, as a texture or a sampler does.
fn module_variables<'t, 'a>(tokens: &'t [Token<'a>]) -> Vec<(&'t Token<'a>, Option<&'a str>)> {
    let mut found = Vec::new();
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate() {
        match token.text {
            "{" | "(" | "[" => depth += 1,
            "}" | ")" | "]" => depth = depth.saturating_sub(1),
            "var" if depth == 0 => {
                let mut name = index + 1;
                let mut space = None;
                if tokens.get(name).is_some_and(|t| t.text == "<") {
                    space = tokens.get(name + 1).map(|t| t.text);
                    while tokens.get(name).is_some_and(|t| t.text != ">") {
                        name += 1;
                    }
                    name += 1;
                }
                found.extend(
                    tokens
                        .get(name)
                        .filter(|t| t.kind == Kind::Ident)
                        .map(|t| (t, space)),
                );
            }
            _ => {}
        }
    }
    found
}

/// Reads a project's modules and checks each alone, and their import paths against each other.
fn read_project(sources: &[ModuleSource]) -> Result<Vec<Pending>, Vec<Problem>> {
    let preprocessor = Preprocessor::default();
    let mut problems = Vec::new();
    let mut pending: Vec<Pending> = Vec::new();
    for ModuleSource { path, source } in sources {
        let place = |at: usize| Some(locate(source, source, at));
        problems.extend(features::check_directive_placement(path, source));
        let mut header = match Header::read(&preprocessor, path, source) {
            Ok(header) => header,
            Err(problem) => {
                problems.push(problem);
                continue;
            }
        };
        let Some(name) = header.name.take() else {
            problems.push(Problem::at(
                path,
                place(0),
                format!(
                    "this file has no import path, so no shader can import it. Start it with a line such as `{IMPORT_PATH_LINE} site::bump`, where the path is a name of your choice."
                ),
            ));
            continue;
        };
        let declared_at = place(source.find(IMPORT_PATH_LINE).unwrap_or(0));
        let refused = if !is_import_path(&name) {
            Some(format!(
                "`{name}` is not an import path. Write names joined by `::`, such as `site::bump`, where each name holds letters, digits and underscores and starts with no digit."
            ))
        } else if format!("{name}::").starts_with(IMPORT_PREFIX) {
            Some(format!(
                "`{name}` is reserved: the import paths that start with `{IMPORT_PREFIX}` belong to the engine's library. Give the module a path of your own, such as `site::bump`."
            ))
        } else {
            pending
                .iter()
                .find(|other| other.module.name == name)
                .map(|other| {
                    format!(
                        "`{name}` is also the import path of {}. Give each module a path of its own.",
                        other.module.path
                    )
                })
        };
        if let Some(message) = refused {
            problems.push(Problem::at(path, declared_at, message));
            continue;
        }
        // The engine lays out the bindings of each kind of shader, so only the shader that reads a
        // resource may declare it. Effects and a tone curve that import one module join into one
        // shader, which holds each of the module's items once, so a private variable of the module
        // would carry one effect's value into the next. A workgroup variable serves compute shaders
        // alone, which join nothing.
        for (variable, space) in module_variables(&tokenize(source)) {
            let message = match space {
                Some("workgroup") => continue,
                Some("private") => format!(
                    "a shared module declares no private variables, and `{}` is one. Effects and tone curves that import one module join into one shader, where they would share it. Declare the variable in the shader that uses it, and give the module's function a pointer to it.",
                    variable.text
                ),
                _ => format!(
                    "a shared module declares no uniforms, storage buffers, textures or samplers, and `{}` is one. Declare it in the shader that reads it, and give the module's function the value that it reads.",
                    variable.text
                ),
            };
            problems.push(Problem::at(path, place(variable.start), message));
        }
        pending.push(header.into_pending(name, path, path, source, true));
    }
    if problems.is_empty() {
        Ok(pending)
    } else {
        Err(problems)
    }
}

/// Composers by capability set, made on first use. Each keeps the library modules it built for
/// earlier variants.
#[derive(Default)]
pub(crate) struct Composers {
    made: Vec<(Capabilities, Composer)>,
}

impl Composers {
    pub fn get(
        &mut self,
        library: &Library,
        capabilities: Capabilities,
    ) -> Result<&mut Composer, Problem> {
        let index = match self.made.iter().position(|(c, _)| *c == capabilities) {
            Some(index) => index,
            None => {
                let composer = library.composer(capabilities)?;
                self.made.push((capabilities, composer));
                self.made.len() - 1
            }
        };
        Ok(&mut self.made[index].1)
    }

    /// Puts `sources` in place of the project's modules, in the library and in each composer. The
    /// composers keep what they built of the engine's modules. A problem leaves both without a
    /// module of the project.
    pub fn set_project(
        &mut self,
        library: &mut Library,
        sources: &[ModuleSource],
    ) -> Result<(), Vec<Problem>> {
        for (_, composer) in &mut self.made {
            for module in library.project_modules() {
                composer.remove_composable_module(&module.name);
            }
        }
        library.set_project(sources)?;
        for (capabilities, composer) in &mut self.made {
            let f16 = capabilities.contains(Capabilities::SHADER_FLOAT16);
            if let Err(problem) = library.compose(library.project_modules(), composer, f16) {
                self.made.clear();
                library.set_project(&[])?;
                return Err(vec![problem]);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decorated_names_become_module_paths() {
        let files = BTreeMap::from([(
            "lib/math.wgsl".to_owned(),
            "#define_import_path null3d::math\nfn square(x: f32) -> f32 { return x * x; }\n"
                .to_owned(),
        )]);
        let library = Library::load(&files).unwrap();
        let decoration = &library.modules()[0].decoration;
        let text = format!("Function [0] 'square{decoration}' is invalid; see square{decoration}.");
        assert_eq!(
            library.undecorate(&text),
            "Function [0] 'null3d::math::square' is invalid; see null3d::math::square."
        );
    }
}
