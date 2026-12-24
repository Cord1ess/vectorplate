# Builds the samples with Illustrator on this computer. Usage: make.ps1 [-Groups paths,colour] [-Version 29]
# Illustrator comes to the front while it works. Save your own open designs first.
param([string[]]$Groups = @('paths','colour','transparency','effects','structure','text','images','formats','postscript','libraries'), [int]$Version = 29)
$ErrorActionPreference = 'Stop'
$Groups = @($Groups | ForEach-Object { $_ -split ',' })
$here = $PSScriptRoot
$out = (Resolve-Path "$here\..\..\samples").Path + '\limits'
$parts = "$out\parts"
New-Item -ItemType Directory -Force $out, $parts | Out-Null

if (-not (Test-Path "$parts\large.jpg")) {
  node "$here\parts.mjs" $parts
  Add-Type -AssemblyName System.Drawing
  foreach ($pair in @(@('rgb.png', 'photo.jpg'), @('large.png', 'large.jpg'))) {
    $picture = [System.Drawing.Image]::FromFile("$parts\$($pair[0])")
    $picture.Save("$parts\$($pair[1])", [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $picture.Dispose()
  }
}

$usersOwn = @(Get-Process Illustrator -ErrorAction SilentlyContinue).Id
$ai = New-Object -ComObject "Illustrator.Application.$Version"
$presets = Join-Path (Split-Path (Split-Path (Split-Path $ai.Path))) 'Presets\en_US'
if (-not (Test-Path $presets)) { $presets = Join-Path $ai.Path 'Presets\en_US' }
$libraries = [ordered]@{}
if ($Groups -contains 'libraries') {
  foreach ($kind in @(@('style', 'Graphic Styles'), @('brush', 'Brushes'), @('swatch', 'Swatches\Patterns'), @('swatch', 'Swatches\Gradients'), @('symbol', 'Symbols'))) {
    Get-ChildItem -Recurse -File "$presets\$($kind[1])" -Filter *.ai | ForEach-Object { $libraries["$($kind[0])-$(($_.BaseName -replace '[^A-Za-z0-9]+', '-').ToLower())"] = $_.FullName }
  }
  foreach ($name in $libraries.Keys) { Copy-Item $libraries[$name] "$parts\lib-$name.ai" -Force }
}
foreach ($group in $Groups) {
  if ($group -eq 'libraries') { $names = @($libraries.Keys) }
  # Libraries go in small steps, so one that is slow or fails does not hold up the rest.
  $steps = New-Object System.Collections.ArrayList
  if ($group -eq 'postscript') {
    node "$here\postscript.mjs" $out
    $names = @(Get-Content "$out\postscript.txt")
  }
  if ($group -in 'libraries', 'postscript') { for ($i = 0; $i -lt $names.Count; $i += 8) { [void]$steps.Add(@($names[$i..([math]::Min($i + 7, $names.Count - 1))])) } } else { [void]$steps.Add(@()) }
  foreach ($step in $steps) {
    $list = ($step | ForEach-Object { "'$_'" }) -join ','
    $script = (Get-Content -Raw -Encoding UTF8 "$here\base.jsx") + (Get-Content -Raw -Encoding UTF8 "$here\$group.jsx") + "`napp.preferences.removePreference('blackPreservation/Export');`nlog.join('\n');"
    $crashed = '|' + ((@(Get-Content "$out\stopped.log" -ErrorAction SilentlyContinue) | ForEach-Object { ($_ -split "`t")[0] }) -join '|') + '|'
    while ($true) {
      $text = $script.Replace('%OUT%', $out.Replace('\', '/')).Replace('%PARTS%', $parts.Replace('\', '/')).Replace("'%LIBRARIES%'", $list).Replace('%CRASHED%', $crashed)
      $file = "$env:TEMP\vectorplate-$group.jsx"
      [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $true))
      try { $ai.DoJavaScriptFile($file); break }
      catch {
        $name = Get-Content "$out\now.txt"
        "$name`tfailed`tIllustrator stopped" | Tee-Object -Append "$out\stopped.log"
        if ($crashed.Contains("|$name|")) { throw }
        $crashed += "$name|"
        # After a fault it can stay open but refuse everything. Only one opened by this script is closed.
        Get-Process Illustrator -ErrorAction SilentlyContinue | Where-Object { $usersOwn -notcontains $_.Id } | Stop-Process -Force
        Start-Sleep 5
        $ai = New-Object -ComObject "Illustrator.Application.$Version"
      }
    }
  }
}
