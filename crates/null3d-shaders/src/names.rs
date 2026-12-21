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

use std::collections::hash_map::Entry;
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

/// Gives each argument, local variable and named expression of each function and entry point its
/// own name, `_`, and the letters that its function's name sets ([`tie_letters`]). The writers
/// make names unique across the whole module, in order, so without this an argument's name would
/// depend on the functions before it. With it, each function's names depend on that function
/// alone, which the pieces of joined effects need: a piece's items must read the same in every
/// build that holds them. The GLSL writer still counts the names that it makes for values without
/// a name across the module, and `pieces.rs` numbers those again in each function of a piece.
///
/// Fails where a tied name meets a name of another function or of the module's items, as naga's
/// writers see names: they would rename one of the two, and the function's text would then follow
/// the other items of its build.
pub(crate) fn tie_locals_to_functions(module: &mut Module) -> Result<(), String> {
    let mut taken: HashMap<String, Owner> = HashMap::new();
    for name in item_names(module) {
        taken
            .entry(writer_name(name))
            .or_insert_with(|| Owner::Item(name.to_owned()));
    }
    for (_, function) in module.functions.iter_mut() {
        let owner = function.name.clone().unwrap_or_default();
        tie_function(&owner, function, &mut taken)?;
    }
    for entry in &mut module.entry_points {
        let owner = entry.name.clone();
        tie_function(&owner, &mut entry.function, &mut taken)?;
    }
    Ok(())
}

/// What holds a name of a module, as naga's writers see it.
enum Owner {
    /// An item of the module: a type, function, global, constant, override or entry point.
    Item(String),
    /// A tied name of the function of this name.
    Function(String),
}

/// Ties the names of `function`, whose name is `owner`, and notes each in `taken`. Two names of
/// one function may meet, as a variable of an inner block may take the name of one outside it:
/// the writers then number the second from the function's own names alone.
fn tie_function(
    owner: &str,
    function: &mut naga::Function,
    taken: &mut HashMap<String, Owner>,
) -> Result<(), String> {
    let letters = tie_letters(owner);
    let arguments = function
        .arguments
        .iter_mut()
        .filter_map(|a| a.name.as_mut());
    let locals = function
        .local_variables
        .iter_mut()
        .filter_map(|(_, l)| l.name.as_mut());
    let expressions = function.named_expressions.values_mut();
    for name in arguments.chain(locals).chain(expressions) {
        let tied = format!("{name}_{letters}");
        match taken.entry(writer_name(&tied)) {
            Entry::Vacant(free) => {
                free.insert(Owner::Function(owner.to_owned()));
            }
            Entry::Occupied(held) => {
                let other = match held.get() {
                    Owner::Function(other) if other == owner => None,
                    Owner::Function(other) => Some(format!("a variable of `{other}`")),
                    Owner::Item(item) => Some(format!("`{item}`")),
                };
                if let Some(other) = other {
                    return Err(format!(
                        "the variable `{name}` of `{owner}` takes the name `{tied}` in a build of joined effects, and {other} has that name too. naga would rename one of them, and effects that share `{owner}` would then not join. Give the variable another name."
                    ));
                }
            }
        }
        *name = tied;
    }
    Ok(())
}

/// Eight letters from `a` to `p`, one for each hexadecimal digit of a hash of a function's name,
/// which its tied names end with. Letters never end a name with a digit, after which naga adds an
/// underscore, and never read as the number that ends a name the GLSL writer made.
fn tie_letters(owner: &str) -> String {
    let hash = pieces::fnv1a(owner);
    (0..8)
        .rev()
        .map(|digit| char::from(b'a' + ((hash >> (4 * digit)) & 0xf) as u8))
        .collect()
}

/// The name that naga's writers keep `name` unique by, before they add a number: `name` in the
/// form that their namer gives it.
fn writer_name(name: &str) -> String {
    naga::proc::Namer::default().call(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names of each function's local variables in `module`, in order.
    fn local_names(module: &Module) -> Vec<String> {
        module
            .functions
            .iter()
            .flat_map(|(_, f)| f.local_variables.iter())
            .filter_map(|(_, local)| local.name.clone())
            .collect()
    }

    #[test]
    fn a_tied_name_follows_its_own_name_and_its_function_alone() {
        // With the function's name first, both variables would be named `blur_h_size`.
        let mut module = naga::front::wgsl::parse_str(
            "fn blur(c: f32) -> f32 { var h_size = c; if c > 0.0 { var h_size = 2.0; return h_size; } return h_size; }
fn blur_h(c: f32) -> f32 { var size = c; return size; }
",
        )
        .expect("the WGSL parses");
        tie_locals_to_functions(&mut module).expect("a name of an inner block may repeat one");
        let (blur, blur_h) = (tie_letters("blur"), tie_letters("blur_h"));
        assert_eq!(
            local_names(&module),
            [
                format!("h_size_{blur}"),
                format!("h_size_{blur}"),
                format!("size_{blur_h}")
            ]
        );
        assert_ne!(blur, blur_h);
        for letters in [blur, blur_h] {
            assert_eq!(letters.len(), 8);
            assert!(
                letters.bytes().all(|b| (b'a'..=b'p').contains(&b)),
                "{letters}"
            );
        }
    }

    #[test]
    fn a_tied_name_that_meets_an_item_of_the_module_fails() {
        let letters = tie_letters("grow");
        let mut module = naga::front::wgsl::parse_str(&format!(
            "const size_{letters}: f32 = 1.0;\nfn grow(c: f32) -> f32 {{ var size = c * size_{letters}; return size; }}\n"
        ))
        .expect("the WGSL parses");
        let error = tie_locals_to_functions(&mut module).expect_err("the names meet");
        assert!(
            error.contains(&format!("`size_{letters}`")) && error.contains("`grow`"),
            "{error}"
        );
    }
}
