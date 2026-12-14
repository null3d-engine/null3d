#include "enums.h"

#include <cctype>
#include <stdexcept>
#include <string>

namespace {

template <typename Enum>
struct Entry {
  std::string_view name;
  Enum value;
};

/** True when an enum's C++ name and a WebGPU word agree, whatever their case and dashes. */
bool Same(std::string_view name, std::string_view word) {
  // A C++ name cannot start with a digit, so Dawn puts an "e" before it.
  if (name.size() > 1 && name[0] == 'e' && std::isdigit(static_cast<unsigned char>(name[1])))
    name.remove_prefix(1);
  size_t n = 0;
  for (const char c : word) {
    if (c == '-') continue;
    if (n == name.size() || std::tolower(static_cast<unsigned char>(name[n])) != c) return false;
    n++;
  }
  return n == name.size();
}

template <typename Enum, size_t N>
Enum Look(const Entry<Enum> (&table)[N], std::string_view word) {
  for (const auto& entry : table)
    if (Same(entry.name, word)) return entry.value;
  throw std::runtime_error("a word that the replay does not know: " + std::string(word));
}

#define E(type, name) {#name, wgpu::type::name}

constexpr Entry<wgpu::TextureFormat> kFormats[] = {
#define F(name) E(TextureFormat, name)
    F(R8Unorm), F(R8Snorm), F(R8Uint), F(R8Sint), F(R16Uint), F(R16Sint), F(R16Float),
    F(RG8Unorm), F(RG8Snorm), F(RG8Uint), F(RG8Sint), F(R32Float), F(R32Uint), F(R32Sint),
    F(RG16Uint), F(RG16Sint), F(RG16Float), F(RGBA8Unorm), F(RGBA8UnormSrgb), F(RGBA8Snorm),
    F(RGBA8Uint), F(RGBA8Sint), F(BGRA8Unorm), F(BGRA8UnormSrgb), F(RGB10A2Uint),
    F(RGB10A2Unorm), F(RG11B10Ufloat), F(RGB9E5Ufloat), F(RG32Float), F(RG32Uint), F(RG32Sint),
    F(RGBA16Uint), F(RGBA16Sint), F(RGBA16Float), F(RGBA32Float), F(RGBA32Uint), F(RGBA32Sint),
    F(Stencil8), F(Depth16Unorm), F(Depth24Plus), F(Depth24PlusStencil8), F(Depth32Float),
    F(Depth32FloatStencil8), F(ETC2RGB8Unorm), F(ETC2RGB8UnormSrgb), F(ETC2RGB8A1Unorm),
    F(ETC2RGB8A1UnormSrgb), F(ETC2RGBA8Unorm), F(ETC2RGBA8UnormSrgb), F(EACR11Unorm),
    F(EACR11Snorm), F(EACRG11Unorm), F(EACRG11Snorm), F(ASTC4x4Unorm), F(ASTC4x4UnormSrgb),
#undef F
};

}  // namespace

#define TABLE(type, ...)                                       \
  template <>                                                  \
  wgpu::type FromWord<wgpu::type>(std::string_view word) {     \
    static constexpr Entry<wgpu::type> kTable[] = __VA_ARGS__; \
    return Look(kTable, word);                                 \
  }

template <>
wgpu::TextureFormat FromWord<wgpu::TextureFormat>(std::string_view word) {
  return Look(kFormats, word);
}

TABLE(FeatureName,
      {E(FeatureName, CoreFeaturesAndLimits), E(FeatureName, RG11B10UfloatRenderable),
       E(FeatureName, TextureCompressionETC2), E(FeatureName, TextureCompressionASTC),
       E(FeatureName, TextureCompressionBC), E(FeatureName, ShaderF16),
       E(FeatureName, TimestampQuery), E(FeatureName, Float32Filterable)})
TABLE(TextureDimension,
      {E(TextureDimension, e1D), E(TextureDimension, e2D), E(TextureDimension, e3D)})
TABLE(TextureViewDimension,
      {E(TextureViewDimension, e1D), E(TextureViewDimension, e2D),
       E(TextureViewDimension, e2DArray), E(TextureViewDimension, Cube),
       E(TextureViewDimension, CubeArray), E(TextureViewDimension, e3D)})
TABLE(TextureAspect, {{"all", wgpu::TextureAspect::All},
                      {"DepthOnly", wgpu::TextureAspect::DepthOnly},
                      {"StencilOnly", wgpu::TextureAspect::StencilOnly}})
TABLE(BufferBindingType,
      {E(BufferBindingType, Uniform), E(BufferBindingType, Storage),
       E(BufferBindingType, ReadOnlyStorage)})
TABLE(SamplerBindingType,
      {E(SamplerBindingType, Filtering), E(SamplerBindingType, NonFiltering),
       E(SamplerBindingType, Comparison)})
TABLE(TextureSampleType,
      {E(TextureSampleType, Float), E(TextureSampleType, UnfilterableFloat),
       E(TextureSampleType, Depth), E(TextureSampleType, Sint), E(TextureSampleType, Uint)})
TABLE(StorageTextureAccess,
      {E(StorageTextureAccess, WriteOnly), E(StorageTextureAccess, ReadOnly),
       E(StorageTextureAccess, ReadWrite)})
TABLE(AddressMode, {E(AddressMode, ClampToEdge), E(AddressMode, Repeat),
                    E(AddressMode, MirrorRepeat)})
TABLE(FilterMode, {E(FilterMode, Nearest), E(FilterMode, Linear)})
TABLE(MipmapFilterMode, {E(MipmapFilterMode, Nearest), E(MipmapFilterMode, Linear)})
TABLE(CompareFunction,
      {E(CompareFunction, Never), E(CompareFunction, Less), E(CompareFunction, Equal),
       E(CompareFunction, LessEqual), E(CompareFunction, Greater), E(CompareFunction, NotEqual),
       E(CompareFunction, GreaterEqual), E(CompareFunction, Always)})
TABLE(StencilOperation,
      {E(StencilOperation, Keep), E(StencilOperation, Zero), E(StencilOperation, Replace),
       E(StencilOperation, Invert), E(StencilOperation, IncrementClamp),
       E(StencilOperation, DecrementClamp), E(StencilOperation, IncrementWrap),
       E(StencilOperation, DecrementWrap)})
TABLE(PrimitiveTopology,
      {E(PrimitiveTopology, PointList), E(PrimitiveTopology, LineList),
       E(PrimitiveTopology, LineStrip), E(PrimitiveTopology, TriangleList),
       E(PrimitiveTopology, TriangleStrip)})
TABLE(IndexFormat, {E(IndexFormat, Uint16), E(IndexFormat, Uint32)})
TABLE(FrontFace, {E(FrontFace, CCW), E(FrontFace, CW)})
TABLE(CullMode, {E(CullMode, None), E(CullMode, Front), E(CullMode, Back)})
TABLE(BlendOperation,
      {E(BlendOperation, Add), E(BlendOperation, Subtract), E(BlendOperation, ReverseSubtract),
       E(BlendOperation, Min), E(BlendOperation, Max)})
TABLE(BlendFactor,
      {E(BlendFactor, Zero), E(BlendFactor, One), E(BlendFactor, Src), E(BlendFactor, OneMinusSrc),
       E(BlendFactor, SrcAlpha), E(BlendFactor, OneMinusSrcAlpha), E(BlendFactor, Dst),
       E(BlendFactor, OneMinusDst), E(BlendFactor, DstAlpha), E(BlendFactor, OneMinusDstAlpha),
       E(BlendFactor, SrcAlphaSaturated), E(BlendFactor, Constant),
       E(BlendFactor, OneMinusConstant)})
TABLE(VertexStepMode, {E(VertexStepMode, Vertex), E(VertexStepMode, Instance)})
TABLE(LoadOp, {E(LoadOp, Load), E(LoadOp, Clear)})
TABLE(StoreOp, {E(StoreOp, Store), E(StoreOp, Discard)})
TABLE(VertexFormat,
      {E(VertexFormat, Uint8x2), E(VertexFormat, Uint8x4), E(VertexFormat, Sint8x2),
       E(VertexFormat, Sint8x4), E(VertexFormat, Unorm8x2), E(VertexFormat, Unorm8x4),
       E(VertexFormat, Snorm8x2), E(VertexFormat, Snorm8x4), E(VertexFormat, Uint16x2),
       E(VertexFormat, Uint16x4), E(VertexFormat, Sint16x2), E(VertexFormat, Sint16x4),
       E(VertexFormat, Unorm16x2), E(VertexFormat, Unorm16x4), E(VertexFormat, Snorm16x2),
       E(VertexFormat, Snorm16x4), E(VertexFormat, Float16x2), E(VertexFormat, Float16x4),
       E(VertexFormat, Float32), E(VertexFormat, Float32x2), E(VertexFormat, Float32x3),
       E(VertexFormat, Float32x4), E(VertexFormat, Uint32), E(VertexFormat, Uint32x2),
       E(VertexFormat, Uint32x3), E(VertexFormat, Uint32x4), E(VertexFormat, Sint32),
       E(VertexFormat, Sint32x2), E(VertexFormat, Sint32x3), E(VertexFormat, Sint32x4)})

std::string_view FormatWord(wgpu::TextureFormat format) {
  // The formats that a pass writes and the replay reads back.
  switch (format) {
    case wgpu::TextureFormat::RGBA8Unorm: return "rgba8unorm";
    case wgpu::TextureFormat::RGBA8UnormSrgb: return "rgba8unorm-srgb";
    case wgpu::TextureFormat::RG11B10Ufloat: return "rg11b10ufloat";
    case wgpu::TextureFormat::RGBA16Float: return "rgba16float";
    case wgpu::TextureFormat::R32Float: return "r32float";
    case wgpu::TextureFormat::Depth32Float: return "depth32float";
    case wgpu::TextureFormat::Depth16Unorm: return "depth16unorm";
    default: throw std::runtime_error("a target format that the replay cannot read back");
  }
}
