#!/usr/bin/env ruby
# Generates H2Bench.xcodeproj from the sources in this folder. Run it again
# after adding or removing files.
#
# The xcodeproj gem ships inside the Homebrew CocoaPods install. A plain Ruby
# may not find it, so the script adds that gem path when the require fails.

require "fileutils"

begin
  require "xcodeproj"
rescue LoadError
  cocoapods_gem_home = "/opt/homebrew/Cellar/cocoapods/1.16.2_2/libexec"
  fallback = Dir.glob("/opt/homebrew/Cellar/cocoapods/*/libexec").max
  ENV["GEM_PATH"] = [ENV["GEM_PATH"], cocoapods_gem_home, fallback,
                     "/opt/homebrew/lib/ruby/gems/3.4.0",
                     "/opt/homebrew/lib/ruby/gems/4.0.0"].compact.reject(&:empty?).join(":")
  Gem.clear_paths
  require "xcodeproj"
end

root = File.expand_path("..", __dir__)
project_path = File.join(root, "H2Bench.xcodeproj")
team = ENV.fetch("H2_DEVELOPMENT_TEAM", "7YJQA645M2")
bundle_id = ENV.fetch("H2_BUNDLE_ID", "com.hiddentao.h2bench")

FileUtils.rm_rf(project_path) if Dir.exist?(project_path)
project = Xcodeproj::Project.new(project_path)

sources_group = project.main_group.new_group("H2Bench", "H2Bench")
source_refs = Dir.glob(File.join(root, "H2Bench", "*.swift")).sort.map do |path|
  sources_group.new_file(File.basename(path))
end

replay_path = File.expand_path("../replay/replay-bench.js", root)
abort "missing replay benchmark: #{replay_path}" unless File.exist?(replay_path)

# Reference the canonical bundle in the replay folder rather than keeping a
# second copy. The app looks it up by file name at run time.
script_ref = project.main_group.new_file("../replay/replay-bench.js")

scene_path = File.expand_path("../scene/scene-bench.js", root)
abort "missing scene benchmark: #{scene_path}" unless File.exist?(scene_path)
scene_ref = project.main_group.new_file("../scene/scene-bench.js")

target = project.new_target(:application, "H2Bench", :ios, "16.0")
target.add_file_references(source_refs)
target.resources_build_phase.add_file_reference(script_ref)
target.resources_build_phase.add_file_reference(scene_ref)
target.add_system_framework("JavaScriptCore")

test_group = project.main_group.new_group("H2BenchUITests", "H2BenchUITests")
test_refs = Dir.glob(File.join(root, "H2BenchUITests", "*.swift")).sort.map do |path|
  test_group.new_file(File.basename(path))
end
test_target = project.new_target(:ui_test_bundle, "H2BenchUITests", :ios, "16.0")
test_target.add_file_references(test_refs)
test_target.add_dependency(target)

target.build_configurations.each do |config|
  settings = {
    "PRODUCT_BUNDLE_IDENTIFIER" => bundle_id,
    "PRODUCT_NAME" => "H2Bench",
    "INFOPLIST_FILE" => "H2Bench/Info.plist",
    "GENERATE_INFOPLIST_FILE" => "NO",
    "SWIFT_VERSION" => "5.0",
    "SWIFT_OPTIMIZATION_LEVEL" => "-O",
    "TARGETED_DEVICE_FAMILY" => "1,2",
    "IPHONEOS_DEPLOYMENT_TARGET" => "16.0",
    "CODE_SIGN_STYLE" => "Automatic",
    "DEVELOPMENT_TEAM" => team,
    "ENABLE_BITCODE" => "NO",
    "ONLY_ACTIVE_ARCH" => "NO",
    "CLANG_ENABLE_MODULES" => "YES",
    "SUPPORTS_MACCATALYST" => "NO",
    "SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD" => "NO"
  }
  config.build_settings.merge!(settings)
end

test_target.build_configurations.each do |config|
  settings = {
    "PRODUCT_BUNDLE_IDENTIFIER" => "#{bundle_id}.uitests",
    "PRODUCT_NAME" => "H2BenchUITests",
    "GENERATE_INFOPLIST_FILE" => "YES",
    "SWIFT_VERSION" => "5.0",
    "TARGETED_DEVICE_FAMILY" => "1,2",
    "IPHONEOS_DEPLOYMENT_TARGET" => "17.0",
    "CODE_SIGN_STYLE" => "Automatic",
    "DEVELOPMENT_TEAM" => team,
    "TEST_TARGET_NAME" => "H2Bench",
    "ONLY_ACTIVE_ARCH" => "NO",
    "SUPPORTS_MACCATALYST" => "NO",
    "SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD" => "NO"
  }
  config.build_settings.merge!(settings)
end

scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target)
scheme.add_test_target(test_target)
scheme.set_launch_target(target)
scheme.save_as(project_path, "H2Bench", true)

project.save
puts "generated #{project_path}"
