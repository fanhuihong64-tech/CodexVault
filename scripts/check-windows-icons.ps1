# Compare the shell-rendered pixels, not the EXE hashes (NSIS patches PE resources).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$config = Get-Content -LiteralPath (Join-Path $root 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version = $config.version
$asset = "icons/CodexVault-$version.ico"
if ($config.bundle.resources.'icons/icon.ico' -ne $asset) { throw 'Unversioned Windows icon' }
if ($config.identifier -ne 'com.codexvault.desktop') { throw 'Unexpected Windows AppUserModelID' }
$source = Join-Path $root 'src-tauri/icons/icon.ico'
$copy = Join-Path $root "src-tauri/target/release/$asset"
# npm can start Windows PowerShell with a module path inherited from pwsh.
# Compare the ICO bytes directly without requiring the Get-FileHash cmdlet.
if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($source)) -cne
    [Convert]::ToBase64String([IO.File]::ReadAllBytes($copy))) {
    throw 'Packaged shortcut icon differs from source'
}

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VaultExtract {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    public static extern uint PrivateExtractIcons(string path, int index, int cx, int cy,
        out IntPtr icon, out uint id, uint count, uint flags);
    [DllImport("user32.dll")]
    public static extern bool DestroyIcon(IntPtr icon);
}
"@

function Get-VaultIconPixels([string]$FileName, [int]$Size) {
    $icon = [IntPtr]::Zero
    $id = [uint32]0
    $count = [VaultExtract]::PrivateExtractIcons($FileName, 0, $Size, $Size, [ref]$icon, [ref]$id, 1, 0)
    if ($count -ne 1 -or $icon -eq [IntPtr]::Zero) { throw "Missing icon in $FileName at $Size px" }
    $stream = [IO.MemoryStream]::new()
    $bitmap = $null
    try {
        $bitmap = [Drawing.Icon]::FromHandle($icon).ToBitmap()
        $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
        return [Convert]::ToBase64String($stream.ToArray())
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
        $stream.Dispose()
        [void][VaultExtract]::DestroyIcon($icon)
    }
}

foreach ($size in 16,24,32,48,64,128,256) {
    $expected = Get-VaultIconPixels $source $size
    foreach ($kind in 'Portable','Setup') {
        $path = Join-Path $root "dist/CodexVault-Tauri-$kind-$version-x64.exe"
        if ((Get-VaultIconPixels $path $size) -cne $expected) {
            throw "$kind $size px does not match the current brand"
        }
    }
}
Write-Output "CodexVault $version portable, setup and shortcut icons match (16-256 px)"
