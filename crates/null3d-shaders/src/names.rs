//! Plain names for composed items. The shader composer adds a long module suffix to each name that
//! a library module declares, so that modules cannot clash. This pass takes the suffix off again,
//! which keeps the WGSL and GLSL output short and readable. A name that two items share keeps its
//! module path as a suffix instead.
//!
//! The engine joins the pieces of effects as text, and each piece comes from a build of its own
//! (see `pieces.rs`). Where two pieces hold an item of one name, the join keeps one of them, so the
//! name must say everything that decides the item's text: the module, the values of the shader
//! defs that the module and the modules it imports test, and the names of the items that it
//! calls. A piece's build therefore names a library item from these alone, and never from the
//! other items that its build happens to hold. Inside a function, the GLSL writer also makes names
//! of its own, which count across the whole shader; `pieces.rs` numbers those again from the start
//! of each function.

use std::collections::{BTreeMap, HashMap, HashSet};

use naga::{Module, UniqueArena};
use naga_oil::compose::ShaderDefValue;

use crate::library::{Library, LibraryModule};
use crate::pieces;

/// What the build of a host of pieces, without a piece, names, as the builds of its pieces take it.
#[derive(Clone, Debug, Default)]
pub(crate) struct HostNames {
    /// The composer's names of the library items that the host's build gives their plain names.
    pub plain: HashSet<String>,
    /// The shader defs of the host's build, with the values that its WGSL defines.
    pub defs: HashMap<String, ShaderDefValue>,
}

/// How a build names the items of library modules.
pub(crate) enum Naming<'a> {
    /// A build that a page uses as it is. An item takes its plain name where no other item of the
    /// build has that name, and the module's path after it where one does.
    Alone,
    /// The build of an effect's piece for a build of `host`. `defs` are the shader defs that the
    /// composer gave its files, and `declared` the names that its entry shader declares.
    ///
    /// An item of the engine keeps the name that the host's build gives it, where the defs that
    /// its module tests have the host's values. Otherwise it takes its plain name only where no
    /// other of the engine's modules declares that name, and a prefix that the defs' values set
    /// where those differ from the host's. An item of the project's takes a prefix that its
    /// module's text and the defs' values set.
    Piece {
        host: &'a HostNames,
        defs: &'a HashMap<String, ShaderDefValue>,
        declared: &'a HashSet<&'a str>,
    },
}

/// Replaces decorated names in `module` with names that `naming` gives. Returns the decorated
/// names of the items that took their plain names.
pub(crate) fn undecorate(
    module: &mut Module,
    library: &Library,
    naming: &Naming,
) -> HashSet<String> {
    let split = |name: &str| -> Option<(String, &LibraryModule)> {
        library.modules().iter().find_map(|m| {
            name.strip_suffix(&m.decoration)
                .map(|item| (item.to_owned(), m))
        })
    };
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for name in item_names(module) {
        let plain = split(name).map_or_else(|| name.to_owned(), |(item, _)| item);
        *counts.entry(plain).or_default() += 1;
    }
    let mut plain = HashSet::new();
    let mut rename = |name: &mut Option<String>| {
        let Some(decorated) = name.as_deref() else {
            return;
        };
        let Some((item, from)) = split(decorated) else {
            return;
        };
        let renamed = match naming {
            Naming::Alone if counts[&item] == 1 => item.clone(),
            Naming::Alone => with_path(&item, from),
            Naming::Piece {
                host,
                defs,
                declared,
            } => piece_name(decorated, &item, from, library, host, defs, declared),
        };
        if renamed == item {
            plain.insert(decorated.to_owned());
        }
        *name = Some(renamed);
    };

    for (_, function) in module.functions.iter_mut() {
        rename(&mut function.name);
    }
    for (_, global) in module.global_variables.iter_mut() {
        rename(&mut global.name);
    }
    for (_, constant) in module.constants.iter_mut() {
        rename(&mut constant.name);
    }
    for (_, value) in module.overrides.iter_mut() {
        rename(&mut value.name);
    }
    // Types live in a set that merges equal values, so renamed types go into a new set. If a
    // rename made two types equal, the handles would shift, so the old names stay.
    let mut types = UniqueArena::new();
    for (handle, ty) in module.types.iter() {
        let mut ty = ty.clone();
        rename(&mut ty.name);
        if types.insert(ty, module.types.get_span(handle)) != handle {
            return plain;
        }
    }
    module.types = types;
    plain
}

/// `item` with the path of its module after it, as two items of one build that share a name take.
fn with_path(item: &str, from: &LibraryModule) -> String {
    format!("{item}_{}", from.name.replace("::", "_"))
}

/// The name of `item`, which the composer calls `decorated`, in the build of a piece.
fn piece_name(
    decorated: &str,
    item: &str,
    from: &LibraryModule,
    library: &Library,
    host: &HostNames,
    defs: &HashMap<String, ShaderDefValue>,
    declared: &HashSet<&str>,
) -> String {
    let state = || -> String {
        let values = from.tested.iter();
        values
            .map(|def| format!("{def}={:?};", defs.get(def)))
            .collect()
    };
    if let Some(text) = &from.prefix {
        let prefix = pieces::prefix_of(&format!("{text}{}", state()));
        return format!("{prefix}{item}");
    }
    let changed = from
        .tested
        .iter()
        .any(|def| defs.get(def) != host.defs.get(def));
    let anchored = !changed && host.plain.contains(decorated);
    let plain = !declared.contains(item) && (anchored || !library.shares(item));
    let name = if plain {
        item.to_owned()
    } else {
        with_path(item, from)
    };
    if changed {
        let prefix = pieces::prefix_of(&format!("{}{}", from.name, state()));
        format!("{prefix}{name}")
    } else {
        name
    }
}

/// The names of the module's named types, functions, global variables, constants, overrides and
/// entry points, which share one namespace in WGSL.
fn item_names(module: &Module) -> impl Iterator<Item = &str> {
    let types = module.types.iter().filter_map(|(_, t)| t.name.as_deref());
    let functions = module
        .functions
        .iter()
        .filter_map(|(_, f)| f.name.as_deref());
    let globals = module
        .global_variables
        .iter()
        .filter_map(|(_, g)| g.name.as_deref());
    let constants = module
        .constants
        .iter()
        .filter_map(|(_, c)| c.name.as_deref());
    let overrides = module
        .overrides
        .iter()
        .filter_map(|(_, o)| o.name.as_deref());
    let entry_points = module.entry_points.iter().map(|e| e.name.as_str());
    types
        .chain(functions)
        .chain(globals)
        .chain(constants)
        .chain(overrides)
        .chain(entry_points)
}

/// Gives each argument, local variable and named expression of each function and entry point a
/// name that starts with its function's name. The writers make names unique across the whole
/// module, in order, so without this an argument's name would depend on the functions before it.
/// With it, each function's names depend on that function alone, which the pieces of joined
/// effects need: a piece's items must read the same in every build that holds them. The GLSL
/// writer still counts the names that it makes for values without a name across the module, and
/// `pieces.rs` numbers those again in each function of a piece.
pub(crate) fn tie_locals_to_functions(module: &mut Module) {
    let tie = |owner: &str, name: &mut Option<String>| {
        if let Some(own) = name.as_deref() {
            *name = Some(format!("{owner}_{own}"));
        }
    };
    let tie_function = |owner: &str, function: &mut naga::Function| {
        for argument in &mut function.arguments {
            tie(owner, &mut argument.name);
        }
        for (_, local) in function.local_variables.iter_mut() {
            tie(owner, &mut local.name);
        }
        for name in function.named_expressions.values_mut() {
            *name = format!("{owner}_{name}");
        }
    };
    for (_, function) in module.functions.iter_mut() {
        let owner = function.name.clone().unwrap_or_default();
        tie_function(&owner, function);
    }
    for entry in &mut module.entry_points {
        let owner = entry.name.clone();
        tie_function(&owner, &mut entry.function);
    }
}
