param(
  [int]$MaxWidth = 1000,
  [long]$Quality = 75
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$srcDir = Join-Path $root 'images'
$outDir = Join-Path $srcDir 'optimized'
$previewOut = Join-Path $root 'preview\images\optimized'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
New-Item -ItemType Directory -Force -Path $previewOut | Out-Null

# 8 rooms to optimize (hall already base64-embedded)
$names = @(
  'small-meeting-1','small-meeting-2','meeting-1','meeting-2','meeting-3',
  'multipurpose-room','health-studio','cooking-studio'
)

# JPEG encoder + quality param
$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
$encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, $Quality)

$results = @()
foreach ($n in $names) {
  $srcPath = Join-Path $srcDir "$n.png"
  $outPath = Join-Path $outDir "$n.jpg"
  $img = [System.Drawing.Image]::FromFile($srcPath)
  try {
    $w = $img.Width; $h = $img.Height
    if ($w -gt $MaxWidth) {
      $nw = $MaxWidth
      $nh = [int][Math]::Round($h * ($MaxWidth / $w))
    } else {
      $nw = $w; $nh = $h
    }
    $bmp = New-Object System.Drawing.Bitmap($nw, $nh)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.DrawImage($img, 0, 0, $nw, $nh)
    $g.Dispose()
    $bmp.Save($outPath, $jpegCodec, $encParams)
    $bmp.Dispose()

    $srcLen = (Get-Item $srcPath).Length
    $outLen = (Get-Item $outPath).Length
    $b64Len = [System.Convert]::ToBase64String([System.IO.File]::ReadAllBytes($outPath)).Length
    $results += [PSCustomObject]@{
      Name = $n
      Dim  = "$w x $h -> $nw x $nh"
      SrcKB = [Math]::Round($srcLen/1KB,1)
      OutKB = [Math]::Round($outLen/1KB,1)
      B64KB = [Math]::Round($b64Len/1KB,1)
    }
  } finally {
    $img.Dispose()
  }
  # mirror to preview
  Copy-Item -Force $outPath (Join-Path $previewOut "$n.jpg")
}
$results | Format-Table -AutoSize
