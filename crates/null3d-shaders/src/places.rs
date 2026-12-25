//! The places that a shader's values take between its vertex stage and its fragment stage.
//!
//! A device says how many it offers, and WebGPU refuses a pipeline that needs more. Some Android
//! phones offer fewer than WebGPU's default and report the default all the same, so nothing on the
//! phone names the fault. The build therefore counts the places itself, as WebGPU does.

use naga::{Binding, BuiltIn, FunctionArgument, FunctionResult, Module, ShaderStage, TypeInner};

use crate::Problem;
use crate::features::RULES_PAGE;

/// The places that every device with the engine's GPU paths offers: two fewer than WebGPU's
/// default, on phones with a small PowerVR GPU.
const OFFERED: usize = 14;

/// The built-in values of the fragment stage that WebGPU counts with its variables.
const COUNTED: [BuiltIn; 6] = [
    BuiltIn::FrontFacing,
    BuiltIn::SampleIndex,
    BuiltIn::SampleMask,
    BuiltIn::PrimitiveIndex,
    BuiltIn::SubgroupInvocationId,
    BuiltIn::SubgroupSize,
];

/// The bindings of a value that a stage takes or gives: its own, or those of its members.
fn bindings<'a>(
    module: &'a Module,
    ty: naga::Handle<naga::Type>,
    own: Option<&'a Binding>,
) -> Vec<&'a Binding> {
    match (own, &module.types[ty].inner) {
        (Some(binding), _) => vec![binding],
        (None, TypeInner::Struct { members, .. }) => members
            .iter()
            .filter_map(|member| member.binding.as_ref())
            .collect(),
        _ => Vec::new(),
    }
}

/// The least number of places with which WebGPU accepts these values: every location lies below it,
/// and the variables fit in it together with the built-in values that count.
fn needed(bindings: &[&Binding]) -> usize {
    let locations: Vec<usize> = bindings
        .iter()
        .filter_map(|binding| match binding {
            Binding::Location { location, .. } => Some(*location as usize),
            Binding::BuiltIn(_) => None,
        })
        .collect();
    let built_ins = bindings
        .iter()
        .filter(|binding| matches!(binding, Binding::BuiltIn(value) if COUNTED.contains(value)))
        .count();
    let above = locations.iter().max().map_or(0, |highest| highest + 1);
    above.max(locations.len() + built_ins)
}

/// The values that a render entry point passes to the fragment stage or takes from the vertex
/// stage, and none for a compute entry point.
fn passed<'a>(module: &'a Module, entry: &'a naga::EntryPoint) -> Vec<&'a Binding> {
    let function = &entry.function;
    match entry.stage {
        ShaderStage::Vertex => function
            .result
            .as_ref()
            .map(|FunctionResult { ty, binding }| bindings(module, *ty, binding.as_ref()))
            .unwrap_or_default(),
        ShaderStage::Fragment => function
            .arguments
            .iter()
            .flat_map(|FunctionArgument { ty, binding, .. }| {
                bindings(module, *ty, binding.as_ref())
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// A problem for each entry point that needs more places than every phone offers.
pub(crate) fn problems(module: &Module, path: &str) -> Vec<Problem> {
    module
        .entry_points
        .iter()
        .map(|entry| (&entry.name, needed(&passed(module, entry))))
        .filter(|&(_, places)| places > OFFERED)
        .map(|(name, places)| {
            Problem::in_file(
                path,
                format!(
                    "`{name}` needs {places} places for the values between the vertex stage and the fragment stage, and some Android phones offer {OFFERED}. They are phones with a small PowerVR GPU, such as the Moto G54 5G and the Moto G73 5G. The shader can draw wrong or fail there, and the phone names no error. Each location takes a place, and so does each number below the highest location. Number the locations from 0 without gaps, and pack small values into one `vec4f`. See {RULES_PAGE}"
                ),
            )
        })
        .collect()
}
