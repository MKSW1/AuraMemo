# AuraMemo Android APK build script
# Usage: powershell -ExecutionPolicy Bypass -File .\build.ps1
$ErrorActionPreference = 'Stop'

$root       = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot= Split-Path -Parent $root
$sdk        = 'C:\Users\28917\AppData\Local\Android\Sdk'
$buildTools = Join-Path $sdk 'build-tools\34.0.0'
$androidJar = Join-Path $sdk 'platforms\android-34\android.jar'
$jdk        = 'C:\Program Files\Java\jdk-17'
$javaHome   = Join-Path $jdk ''
$javac      = Join-Path $jdk 'bin\javac.exe'
$keytool    = Join-Path $jdk 'bin\keytool.exe'

$appDir     = Join-Path $root 'app\src\main'
$resDir     = Join-Path $appDir 'res'
$assetsDir  = Join-Path $appDir 'assets'
$wwwDir     = Join-Path $assetsDir 'www'
$manifest   = Join-Path $appDir 'AndroidManifest.xml'
$javaSrcDir = Join-Path $appDir 'java\com\auramemo\app'
$javaSrcs   = Get-ChildItem -LiteralPath $javaSrcDir -Filter '*.java' -File | ForEach-Object { $_.FullName }
$buildDir   = Join-Path $root 'build'
$outDir     = Join-Path $root 'output'
$keystore   = Join-Path $root 'keystore\auramemo-release.jks'
$alias      = 'auramemo'
$storePass  = 'auramemo2026'
$keyPass    = 'auramemo2026'
$apkName    = 'AuraMemo-1.1.23.apk'

foreach ($p in @($buildTools, $androidJar, $javac, $resDir, $manifest, $javaSrcDir)) {
    if (-not (Test-Path -LiteralPath $p)) { throw "Missing required path: $p" }
}
if (-not $javaSrcs -or $javaSrcs.Count -lt 1) { throw 'No Java sources found' }

if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
if (Test-Path -LiteralPath $buildDir) { Remove-Item -LiteralPath $buildDir -Recurse -Force }
New-Item -ItemType Directory -Path $buildDir | Out-Null
$genDir = Join-Path $buildDir 'gen'
$classesDir = Join-Path $buildDir 'classes'
$dexDir = Join-Path $buildDir 'dex'
New-Item -ItemType Directory -Path $genDir, $classesDir, $dexDir | Out-Null

Write-Host '==> 1/8 stage static UI into APK assets'
if (Test-Path -LiteralPath $wwwDir) { Remove-Item -LiteralPath $wwwDir -Recurse -Force }
New-Item -ItemType Directory -Path $wwwDir | Out-Null
Copy-Item -LiteralPath (Join-Path $projectRoot 'index.html') -Destination $wwwDir
Copy-Item -LiteralPath (Join-Path $projectRoot 'liquid.html') -Destination $wwwDir
Copy-Item -LiteralPath (Join-Path $projectRoot 'sw.js') -Destination $wwwDir
Copy-Item -LiteralPath (Join-Path $projectRoot 'pages') -Destination $wwwDir -Recurse
Copy-Item -LiteralPath (Join-Path $projectRoot 'assets') -Destination $wwwDir -Recurse
$videoDir = Join-Path $wwwDir 'media'
New-Item -ItemType Directory -Path $videoDir | Out-Null
$ambientVideo = Join-Path $projectRoot 'database\media\reference-space.mp4'
if (Test-Path -LiteralPath $ambientVideo) {
    Copy-Item -LiteralPath $ambientVideo -Destination $videoDir
} else {
    Write-Warning 'database\\media\\reference-space.mp4 不存在，APK 将使用 CSS 渐变背景。'
}
# 内置曲库音频也随 APK 打包；播放器请求 /media/xxx.mp3 时由
# MainActivity 直接读 assets/www/media，避免每次播放再走隧道下载。
$audioDir = Join-Path $projectRoot 'database\media'
if (Test-Path -LiteralPath $audioDir) {
    Get-ChildItem -LiteralPath $audioDir -File |
        Where-Object { $_.Extension -match '^\.(mp3|wav|flac|m4a|ogg)$' } |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $videoDir -Force }
}

Write-Host '==> 2/8 compile resources'
& (Join-Path $buildTools 'aapt2.exe') compile --dir $resDir -o (Join-Path $buildDir 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

Write-Host '==> 3/8 link resources and generate R.java'
& (Join-Path $buildTools 'aapt2.exe') link `
    -o (Join-Path $buildDir 'base.apk') `
    -I $androidJar `
    --manifest $manifest `
    -R (Join-Path $buildDir 'res.zip') `
    --java $genDir `
    --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

Write-Host '==> 4/8 compile Java'
$rJava = Join-Path $genDir 'com\auramemo\app\R.java'
& $javac -encoding UTF-8 -source 8 -target 8 -classpath $androidJar -d $classesDir $rJava @javaSrcs
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

Write-Host '==> 5/8 dex'
$classFiles = Get-ChildItem -LiteralPath $classesDir -Filter '*.class' -Recurse | ForEach-Object { $_.FullName }
& (Join-Path $buildTools 'd8.bat') --lib $androidJar --min-api 24 --output $dexDir @classFiles
if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

Write-Host '==> 6/8 package classes.dex and static assets'
$unsigned = Join-Path $buildDir 'unsigned.apk'
Copy-Item -LiteralPath (Join-Path $buildDir 'base.apk') -Destination $unsigned -Force
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($unsigned, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    foreach ($dex in Get-ChildItem -LiteralPath $dexDir -Filter '*.dex') {
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $dex.FullName, $dex.Name, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }

    # aapt2 -A 在 Windows 上可能把资源名写成反斜杠，Android AssetManager 只认 /。
    # 因此手工写入 assets/www/**，强制使用 POSIX 分隔符，保证 getAssets().open("www/...") 可读。
    $prefix = $assetsDir.TrimEnd('\') + '\'
    $assetFiles = Get-ChildItem -LiteralPath $assetsDir -Recurse -File
    foreach ($file in $assetFiles) {
        $relative = $file.FullName.Substring($prefix.Length).Replace('\', '/')
        $entryName = 'assets/' + $relative
        $entry = $zip.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
        $input = [System.IO.File]::OpenRead($file.FullName)
        try {
            $output = $entry.Open()
            try { $input.CopyTo($output) } finally { $output.Dispose() }
        } finally { $input.Dispose() }
    }
} finally { $zip.Dispose() }

Write-Host '==> 7/8 zipalign'
$aligned = Join-Path $buildDir 'aligned.apk'
& (Join-Path $buildTools 'zipalign.exe') -f 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

Write-Host '==> 8/8 sign'
if (-not (Test-Path -LiteralPath $keystore)) {
    $ksDir = Split-Path -Parent $keystore
    if (-not (Test-Path -LiteralPath $ksDir)) { New-Item -ItemType Directory -Path $ksDir | Out-Null }
    & $keytool -genkeypair -v -keystore $keystore -alias $alias -keyalg RSA -keysize 2048 -validity 10000 `
        -storepass $storePass -keypass $keyPass `
        -dname 'CN=AuraMemo, OU=Android, O=AuraMemo, L=Zhengzhou, ST=Henan, C=CN'
    if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
}
$signed = Join-Path $outDir $apkName
& (Join-Path $buildTools 'apksigner.bat') sign `
    --ks $keystore --ks-key-alias $alias `
    --ks-pass "pass:$storePass" --key-pass "pass:$keyPass" `
    --out $signed $aligned
if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }

Write-Host '==> verify'
& (Join-Path $buildTools 'apksigner.bat') verify --verbose $signed
if ($LASTEXITCODE -ne 0) { throw 'apksigner verify failed' }
& (Join-Path $buildTools 'aapt2.exe') dump badging $signed | Select-Object -First 8

$item = Get-Item -LiteralPath $signed
Write-Host ('DONE: ' + $item.FullName + '  ' + [math]::Round($item.Length / 1MB, 2) + ' MB')





