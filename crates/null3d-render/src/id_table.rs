//! The tables of the builders' GPU object ids. Each kind of object has numbers of its own, and no
//! two objects of one kind may share one. A builder names every range of its ids in one
//! [`id_table!`] for each kind, and a test walks the same tables, so a new range is in the check
//! from the start. The passes that both builders make take their ids from one [`IdRow`] (see
//! [`crate::shared_ids`]), which each builder's tables hold as their first range.

/// The first id of the fragment forms of compute passes. The ranges that grow with the scene end
/// below it.
pub(crate) const FALLBACK_IDS: u32 = 1 << 20;

/// The first id of each kind of object, where the lines of an [`id_table!`] start.
pub(crate) const FIRST_ID: u32 = 1;

/// The next free id of each kind of object. A pass takes the ids of its objects from a row, each
/// take moves the row on, and so no two passes that take from one row share an id.
#[derive(Clone, Copy, Debug)]
pub(crate) struct IdRow {
    pub(crate) buffers: u32,
    pub(crate) textures: u32,
    pub(crate) samplers: u32,
    pub(crate) groups: u32,
    pub(crate) pipelines: u32,
}

impl IdRow {
    /// A row that starts at the same id for each kind.
    pub(crate) const fn from(first: u32) -> Self {
        Self {
            buffers: first,
            textures: first,
            samplers: first,
            groups: first,
            pipelines: first,
        }
    }

    /// The first of `count` buffers in a row.
    pub(crate) const fn buffers(&mut self, count: u32) -> u32 {
        take(&mut self.buffers, count)
    }

    /// The first of `count` textures or texture views in a row.
    pub(crate) const fn textures(&mut self, count: u32) -> u32 {
        take(&mut self.textures, count)
    }

    /// The first of `count` samplers in a row.
    pub(crate) const fn samplers(&mut self, count: u32) -> u32 {
        take(&mut self.samplers, count)
    }

    /// The first of `count` bind groups in a row.
    pub(crate) const fn groups(&mut self, count: u32) -> u32 {
        take(&mut self.groups, count)
    }

    /// The first of `count` compute pipelines in a row.
    pub(crate) const fn pipelines(&mut self, count: u32) -> u32 {
        take(&mut self.pipelines, count)
    }
}

/// Moves `next` on by `count` ids, and returns the first of them.
const fn take(next: &mut u32, count: u32) -> u32 {
    let first = *next;
    *next += count;
    first
}

/// Objects of one kind that take ids in a row: what they are, the first id and their count.
#[cfg(test)]
pub(crate) type Run = (&'static str, u32, u32);

/// Names the ids of one kind of object: each line gives a name and how many ids it takes, and the
/// ids count on from line to line, from [`FIRST_ID`]. A line can give its first id too, as in
/// `NAME = 1 << 22, 8;`, and the lines after it count on from there. The name becomes a constant,
/// and a test build lists the lines in a table for [`assert_apart`].
macro_rules! id_table {
    ($table:ident: $($(#[$doc:meta])* $vis:vis $name:ident $(= $first:expr)?, $count:expr;)*) => {
        crate::id_table::id_table! { @first crate::id_table::FIRST_ID; $($(#[$doc])* $vis $name $(= $first)?, $count;)* }
        #[cfg(test)]
        pub const $table: &[crate::id_table::Run] = &[$((stringify!($name), $name, $count)),*];
    };
    (@first $at:expr;) => {};
    (@first $at:expr; $(#[$doc:meta])* $vis:vis $name:ident, $count:expr; $($rest:tt)*) => {
        $(#[$doc])* $vis const $name: u32 = $at;
        crate::id_table::id_table! { @first $name + $count; $($rest)* }
    };
    (@first $at:expr; $(#[$doc:meta])* $vis:vis $name:ident = $first:expr, $count:expr; $($rest:tt)*) => {
        $(#[$doc])* $vis const $name: u32 = $first;
        crate::id_table::id_table! { @first $name + $count; $($rest)* }
    };
}
pub(crate) use id_table;

/// Fails when two of the runs of one kind of object share an id, or one takes an id of the
/// fragment forms of compute passes.
#[cfg(test)]
pub(crate) fn assert_apart(kind: &str, runs: &[Run]) {
    let mut runs = runs.to_vec();
    let forms = crate::fullscreen::FullscreenIds::FORM_IDS;
    runs.push(("the fragment forms", FALLBACK_IDS, forms));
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

#[cfg(test)]
mod tests {
    use super::{IdRow, assert_apart};

    mod counted {
        super::super::id_table! { THINGS:
            pub FIRST, 3;
            pub SECOND, 1;
            pub FAR = 100, 2;
            pub LAST, 5;
        }
    }

    #[test]
    fn a_tables_ids_count_on_from_line_to_line() {
        assert_eq!(
            [counted::FIRST, counted::SECOND, counted::FAR, counted::LAST],
            [1, 4, 100, 102]
        );
        assert_eq!(
            counted::THINGS,
            [
                ("FIRST", 1, 3),
                ("SECOND", 4, 1),
                ("FAR", 100, 2),
                ("LAST", 102, 5)
            ]
        );
        assert_apart("things", counted::THINGS);
    }

    #[test]
    fn a_row_counts_each_kind_of_object_apart() {
        let mut ids = IdRow::from(7);
        assert_eq!((ids.buffers(2), ids.buffers(1)), (7, 9));
        assert_eq!((ids.textures(4), ids.textures(1)), (7, 11));
        assert_eq!(
            (ids.samplers(1), ids.groups(1), ids.pipelines(1)),
            (7, 7, 7)
        );
    }

    #[test]
    #[should_panic(expected = "two things share the id 5")]
    fn two_ranges_that_overlap_fail() {
        assert_apart("things", &[("a", 1, 5), ("b", 5, 1)]);
    }

    #[test]
    #[should_panic(expected = "the fragment forms")]
    fn a_range_that_reaches_the_fragment_forms_fails() {
        assert_apart("things", &[("a", 1, super::FALLBACK_IDS)]);
    }
}
