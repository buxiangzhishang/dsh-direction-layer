<#
.SYNOPSIS
  Securely store the Direction Layer external-provider API key in the current
  user's environment as DIRECTION_API_KEY, without echoing or logging it.

.DESCRIPTION
  The key is read with Read-Host -AsSecureString (input hidden) and written to
  the User environment scope. DSH must be fully quit and reopened afterwards so
  the plugin process picks up the new environment variable.

  The key is never written to this repository or to the DSH profile config.

.EXAMPLE
  pwsh -NoProfile -File .\scripts\set-direction-key.ps1

.EXAMPLE
  pwsh -NoProfile -File .\scripts\set-direction-key.ps1 -Status

.EXAMPLE
  pwsh -NoProfile -File .\scripts\set-direction-key.ps1 -Clear
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$EnvName = 'DIRECTION_API_KEY',
  [switch]$Clear,
  [switch]$Status
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($EnvName -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
  throw "Invalid environment variable name: $EnvName"
}

function Get-ScopeValue([string]$name, [string]$scope) {
  $value = [Environment]::GetEnvironmentVariable($name, $scope)
  if ([string]::IsNullOrEmpty($value)) { return $null }
  return $value
}

function Show-Status {
  foreach ($scope in @('User', 'Machine', 'Process')) {
    $value = Get-ScopeValue $EnvName $scope
    if ($null -eq $value) {
      Write-Host ("{0,-9} {1}: not set" -f $scope, $EnvName)
    } else {
      Write-Host ("{0,-9} {1}: set (length {2}, value hidden)" -f $scope, $EnvName, $value.Length)
    }
  }
}

if ($Status) {
  Show-Status
  exit 0
}

if ($Clear) {
  if (-not $PSCmdlet.ShouldProcess("user environment variable $EnvName", 'Remove')) { exit 0 }
  [Environment]::SetEnvironmentVariable($EnvName, $null, 'User')
  [Environment]::SetEnvironmentVariable($EnvName, $null, 'Process')
  Write-Host "Removed $EnvName from the User environment."
  Write-Host 'Fully quit DSH and reopen it to apply the change.'
  exit 0
}

$secure = Read-Host -Prompt "Paste $EnvName (input hidden), then press Enter" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $entered = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
$value = if ($null -eq $entered) { '' } else { $entered.Trim() }
$entered = $null
$secure.Dispose()

if ([string]::IsNullOrWhiteSpace($value)) {
  Write-Error 'No value entered; nothing changed.'
  exit 1
}
if ($value -match '\s') {
  Write-Error 'The key contains whitespace; nothing changed.'
  exit 1
}

if (-not $PSCmdlet.ShouldProcess("user environment variable $EnvName", 'Set')) {
  $value = $null
  exit 0
}

[Environment]::SetEnvironmentVariable($EnvName, $value, 'User')
[Environment]::SetEnvironmentVariable($EnvName, $value, 'Process')

# Notify Explorer/top-level windows so applications started afterwards inherit
# the updated environment. Best effort only; failure does not lose the value.
try {
  if (-not ('DirectionKeyEnvBroadcast' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DirectionKeyEnvBroadcast {
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
  public static void Send() {
    UIntPtr result;
    SendMessageTimeout(new IntPtr(0xffff), 0x001A, UIntPtr.Zero, "Environment", 2, 5000, out result);
  }
}
'@
  }
  [DirectionKeyEnvBroadcast]::Send()
} catch {
  Write-Warning 'Could not broadcast the environment change; sign out/in or start DSH from a new terminal if it does not see the key.'
}

$persisted = Get-ScopeValue $EnvName 'User'
$ok = ($null -ne $persisted) -and ($persisted -ceq $value)
$length = $value.Length
$persisted = $null
$value = $null

if (-not $ok) {
  Write-Error "Could not verify that $EnvName was saved to the User environment."
  exit 1
}

Write-Host "Saved $EnvName to the User environment (length $length, value hidden)."
Write-Host 'Fully quit DSH (including tray/background) and reopen it, then run /direction show to verify provider status.'
