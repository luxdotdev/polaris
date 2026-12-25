Pod::Spec.new do |s|
  s.name           = 'PolarisHomeCache'
  s.version        = '1.0.0'
  s.summary        = 'Keeps the last known Home rows on this iPhone'
  s.description    = 'Small files under complete data protection, left out of backups'
  s.author         = 'Polaris'
  s.homepage       = 'https://github.com/lucasdoell/polaris'
  s.license        = 'Apache-2.0'
  s.platform       = :ios, '16.4'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }

  s.source_files = '**/*.swift'
end
