//! The tables of the builders' GPU object ids. Each kind of object has numbers of its own, and no
//! two objects of one kind may share one. A builder names every range of its ids in one
//! [`id_table!`] for each kind, and a test walks the same tables, so a new range is in the check
//! from the start.

/// The first id of the fragment forms of compute passes. The ranges that grow with the scene end
/// below it.
pub(crate) const FALLBACK_IDS: u32 = 1 << 20;

/// Objects of one kind that take ids in a row: what they are, the first id and their count.
#[cfg(test)]
pub(crate) type Run = (&'static str, u32, u32);

/// Names the ids of one kind of object: each line gives a name, its first id and how many ids it
/// takes. The name becomes a constant, and a test build lists the lines in a table for
/// [`assert_apart`].
macro_rules! id_table {
    ($table:ident: $($(#[$doc:meta])* $vis:vis $name:ident = $first:expr, $count:expr;)*) => {
        $($(#[$doc])* $vis const $name: u32 = $first;)*
        #[cfg(test)]
        pub const $table: &[crate::id_table::Run] = &[$((stringify!($name), $first, $count)),*];
    };
}
pub(crate) use id_table;

/// Fails when two of the runs of one kind of object share an id.
#[cfg(test)]
pub(crate) fn assert_apart(kind: &str, runs: &[Run]) {
    let mut runs = runs.to_vec();
    runs.sort_unstable_by_key(|&(_, first, _)| first);
    for pair in runs.windows(2) {
        let [(what, first, count), (next, next_first, _)] = pair else {
            unreachable!("a window holds two runs");
        };
        assert!(
            first + count <= *next_first,
            "two {kind} share the id {next_first}: {what} from {first} for {count}, and {next}"
        );
    }
}

/// Fails when the module `ids` of a builder's `source` names an id outside its tables, where
/// [`assert_apart`] would not see it.
#[cfg(test)]
pub(crate) fn assert_all_in_tables(source: &str) {
    let start = source
        .find("\nmod ids {")
        .expect("the builder has a module of ids");
    let module = &source[start..];
    let module = &module[..module.find("\n}\n").expect("the module ends")];
    for line in module.lines() {
        assert!(
            !line.contains("const ") || line.contains("const fn "),
            "an id outside the tables: {line}"
        );
    }
}
