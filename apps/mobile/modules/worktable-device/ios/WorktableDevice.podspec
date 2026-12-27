Pod::Spec.new do |s|
  s.name = 'WorktableDevice'
  s.version = '0.1.0'
  s.summary = 'Access authorized Worktable content in the phone app.'
  s.homepage = 'https://worktable.dev'
  s.author = 'Reva Labs'
  s.license = 'AGPL-3.0-only'
  s.source = { :git => 'https://github.com/worktable/worktable-dev.git' }
  s.platform = :ios, '16.4'
  s.static_framework = true
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
