Pod::Spec.new do |s|
  s.name           = 'EidolonUi'
  s.version        = '1.0.0'
  s.summary        = 'UIKit settings React Native has no prop for'
  s.description    = 'Lets a bar of the app shape the scroll edge effect under it, as UIKit bars do'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'LAPLACE Live!'
  s.homepage       = 'https://github.com/laplace-live/eidolon'
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/laplace-live/eidolon.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
