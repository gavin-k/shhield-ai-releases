require 'yaml'

workflow = YAML.safe_load_file(File.expand_path('../.github/workflows/validate-windows.yml', __dir__))
raise 'Manual dispatch only' unless workflow.fetch('on').keys == ['workflow_dispatch']
raise 'Read-only default token required' unless workflow.fetch('permissions') == { 'contents' => 'read' }
jobs = workflow.fetch('jobs')
raise 'Validation must not publish or run other platforms' unless jobs.keys.sort == %w[validate windows]
build = jobs.fetch('windows')
raise 'Source validation must gate builds' unless build.fetch('needs') == 'validate'
raise 'Reuse Windows packaging' unless build.fetch('uses') == './.github/workflows/bundle-windows.yml'
raise 'OIDC signing permission required' unless build.fetch('permissions') == { 'contents' => 'read', 'id-token' => 'write' }
raise 'Signed staging only' unless build.fetch('with') == {
  'version' => '${{ inputs.version }}', 'source_sha' => '${{ inputs.source_sha }}',
  'channel' => 'staging', 'signing' => true, 'bundle_git' => true
}
raise 'Signing credentials must be inherited' unless build.fetch('secrets') == 'inherit'

steps = jobs.fetch('validate').fetch('steps')
identity_check = steps.find { |step| step['name'] == 'Validate build identity' }.fetch('run')
raise 'Main-only guard missing' unless identity_check.include?('test "$GITHUB_REF" = refs/heads/main')
raise 'Shared input validation missing' unless identity_check.include?('validateIdentity({')
source_checkout = steps.find { |step| step.dig('with', 'repository') == 'gavin-k/shhield-ai' }.fetch('with')
raise 'Source must be pinned with full history' unless source_checkout['ref'] == '${{ inputs.source_sha }}' &&
  source_checkout['fetch-depth'] == 0 && source_checkout['persist-credentials'] == false
source_check = steps.last.fetch('run')
raise 'Exact source check missing' unless source_check.include?('test "$(git rev-parse HEAD)" = "$SOURCE_SHA"')
raise 'Reviewed source ancestry check missing' unless source_check.include?('git merge-base --is-ancestor "$SOURCE_SHA" origin/main')

packaging = YAML.safe_load_file(File.expand_path('../.github/workflows/bundle-windows.yml', __dir__))
job = packaging.fetch('jobs').fetch('package-windows')
raise 'OIDC environment changed' unless job.fetch('environment') == "${{ inputs.signing && 'signing' || '' }}"
raise 'Signature verification missing' unless job.fetch('steps').any? { |step| step['name'] == 'Verify signatures' && step.fetch('run').include?('Get-AuthenticodeSignature') }
bundle_git = (packaging['on'] || packaging.fetch(true)).fetch('workflow_call').fetch('inputs').fetch('bundle_git')
raise 'Bundled git must stay opt-in' unless bundle_git['default'] == false && bundle_git['type'] == 'boolean'
raise 'Bundled git switch must follow the input' unless job.fetch('env')['SHHIELD_BUNDLE_GIT'] == "${{ inputs.bundle_git && '1' || '' }}"
names = job.fetch('steps').map { |step| step['name'] }
git_steps = ['Validate bundled git signing', 'List unsigned bundled git binaries', 'Sign bundled git binaries']
raise 'Bundled git signing steps missing' unless (git_steps - names).empty?
raise 'Bundled git must be signed before the MSI harvests it' unless names.index('Sign bundled git binaries') < names.index('Prepare WiX MSI')
git_steps.each do |name|
  condition = job.fetch('steps').find { |step| step['name'] == name }.fetch('if')
  raise "#{name} must only run when git is bundled" unless condition.include?('inputs.bundle_git')
end
verify = job.fetch('steps').find { |step| step['name'] == 'Verify signatures' }.fetch('run')
raise 'Bundled git signatures must be verified' unless verify.include?('resources/git')
smoke = job.fetch('steps').find { |step| step['name'] == 'Smoke MSI lifecycle' }.fetch('run')
raise 'Bundled git must be smoke tested when shipped' unless smoke.include?("-ExpectGit:($env:BUNDLE_GIT -eq 'true')")
release = File.read(File.expand_path('../.github/workflows/release.yml', __dir__))
raise 'Releases must not bundle git before the licence review ends' if release.include?('bundle_git')
raise 'Portable packaging is no longer supported' if job.fetch('steps').any? { |step| step['name']&.match?(/Portable/i) }

puts 'Windows-only signed staging, source guards, OIDC and MSI-only packaging verified'
