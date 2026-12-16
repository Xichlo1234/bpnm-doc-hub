# Windows PowerShell 5.1. Upgrade the SGII operator's existing paired PC.
# No files are touched in the key store or in the Google Drive folder.
[CmdletBinding()]
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$env:NODE_OPTIONS = ''
$env:NODE_PATH = ''
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$app = Join-Path $env:LOCALAPPDATA 'DocHub-SGII-LocalRecovery'
$kit = Join-Path $env:LOCALAPPDATA 'DocHub-Verify-document-manage'
$client = Join-Path $app 'installation.json'
$settings = Join-Path $kit 'verifier.json'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Assert-SgiiPrivate([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  $acl = $item.GetAccessControl()
  $rules = $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if (!$item.PSIsContainer -or $item.FullName -cne $Path -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      !$acl.AreAccessRulesProtected -or $rules.Count -ne 2 -or
      @($rules | Where-Object { $_.IdentityReference.Value -notin @($sid,'S-1-5-18') }).Count) { throw 'Private folder check failed.' }
}
function Get-SgiiDigest([string]$Path) {
  $f = Get-Item -LiteralPath $Path -Force
  if ($f.PSIsContainer -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link or directory.' }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
Assert-SgiiPrivate $app
Assert-SgiiPrivate $kit
$local = Get-Content -LiteralPath $client -Raw -Encoding UTF8 | ConvertFrom-Json
$cfg = Get-Content -LiteralPath $settings -Raw -Encoding UTF8 | ConvertFrom-Json
if ($cfg.tenant -cne 'document-manage' -or $cfg.base -cnotmatch '^D:\\[A-Za-z0-9_-]+$' -or
    $local.folder -cnotmatch '^D:\\KhoiPhuc-SGII-\d{8}-\d{6}$') { throw 'Check SGII verifier and launcher.' }
Assert-SgiiPrivate $cfg.base
Assert-SgiiPrivate $local.folder
$helper = Join-Path $local.folder 'Khoi-phuc-SGII.mjs'
if ((Get-SgiiDigest $helper) -cne $local.digest) { throw 'Unrecognized recovery tool.' }
if ((Get-SgiiDigest (Join-Path $app 'open-local-recovery.mjs')) -cne (Get-SgiiDigest (Join-Path $PSScriptRoot 'open-local-recovery.mjs'))) {
  throw 'Unexpected URI handler.'
}
$task = Get-ScheduledTask -TaskName 'DocHub-Verify-document-manage'
if ($task.State -ne 'Ready') { throw 'Wait for the paired task to be ready.' }
$deps = [ordered]@{}
$files = @('scripts/backup/archive.mjs','scripts/backup/snapshot.mjs','scripts/lib/tenant.mjs',
  'scripts/lib/preflight-core.mjs','scripts/preflight.mjs','src/server/utils/partnerCodes.mjs','wrangler.jsonc')
foreach ($schema in (Get-ChildItem -LiteralPath (Join-Path $repo 'migrations') -File -Filter '*.sql')) {
  $files += 'migrations/' + $schema.Name
}
foreach ($file in $files) {
  $deps[$file] = Get-SgiiDigest (Join-Path $kit $file)
  if ($deps[$file] -cne (Get-SgiiDigest (Join-Path $repo $file))) { throw "Verifier dependency mismatch $file" }
}
$updates = [ordered]@{}
foreach ($file in @('restore.mjs','latest-recovery.mjs','auto-verify.mjs','recovery-console.mjs')) {
  $src = Join-Path $PSScriptRoot $file
  & $node --check $src
  if ($LASTEXITCODE) { throw "Cannot validate $file" }
  if ($file -eq 'recovery-console.mjs') {
    $updates[$helper] = $src
  } else {
    $rel = 'scripts/google-drive/' + $file
    $updates[(Join-Path $kit $rel)] = $src
    if ($file -ne 'auto-verify.mjs') { $deps[$rel] = Get-SgiiDigest $src }
  }
}
if ($CheckOnly) { Write-Output 'SGII upgrade preflight passed.'; return }

# Seed or verify the independent encrypted copy before switching launchers.
$seed = @'
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const {syncLatest}=await import(pathToFileURL(process.argv[2]).href);
const cfg=JSON.parse(readFileSync(process.argv[3],'utf8').replace(/^\uFEFF/,''));
console.log(JSON.stringify(syncLatest(cfg)));
'@
$seed | & $node --input-type=module - (Join-Path $PSScriptRoot 'latest-recovery.mjs') $settings
if ($LASTEXITCODE) { throw 'Unable to verify encrypted SGII copy.' }
$tag = [guid]::NewGuid().ToString()
$cfg | Add-Member -MemberType NoteProperty -Name mirror -Value $true -Force
$next = [ordered]@{folder=$local.folder;digest=Get-SgiiDigest $updates[$helper];dependencies=$deps}
$changes = @()
foreach ($target in @($updates.Keys)+@($settings,$client)) {
  $tmp = "$target.pending-$tag"
  if (Test-Path -LiteralPath $tmp) { throw 'Temporary name conflict.' }
  if ($target -eq $client) { $next | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $tmp -Encoding UTF8 }
  elseif ($target -eq $settings) { $cfg | ConvertTo-Json | Set-Content -LiteralPath $tmp -Encoding UTF8 }
  else {
    [IO.File]::Copy($updates[$target],$tmp,$false)
    if ((Get-SgiiDigest $tmp) -cne (Get-SgiiDigest $updates[$target])) { throw 'Staged code mismatch.' }
  }
  $prior = $null
  if (Test-Path -LiteralPath $target) { $prior = Get-SgiiDigest $target }
  $changes += [pscustomobject]@{target=$target;tmp=$tmp;previous="$target.previous-$tag";prior=$prior;digest=Get-SgiiDigest $tmp}
}
if ((Get-ScheduledTask -TaskName $task.TaskName).State -ne 'Ready') { throw 'Task started. Retry when idle.' }
$done = @()
try {
  foreach ($change in $changes) {
    if ($change.prior) {
      if ((Get-SgiiDigest $change.target) -cne $change.prior) { throw 'Target changed.' }
      [IO.File]::Replace($change.tmp,$change.target,$change.previous)
    } else { [IO.File]::Move($change.tmp,$change.target) }
    $done = @($change)+$done
    if ((Get-SgiiDigest $change.target) -cne $change.digest) { throw 'Installed code mismatch.' }
  }
  foreach ($mode in @('D','Drive')) {
    & $node -- $helper $mode --verify-only
    if ($LASTEXITCODE) { throw 'Recovery self-test failed.' }
  }
} catch {
  foreach ($change in $done) {
    if ($change.prior -and (Get-SgiiDigest $change.target) -ceq $change.digest) {
      [IO.File]::Replace($change.previous,$change.target,"$($change.target).failed-$tag")
    }
  }
  throw
}
Write-Output "Both SGII recovery sources verified. Installation ID $tag"
