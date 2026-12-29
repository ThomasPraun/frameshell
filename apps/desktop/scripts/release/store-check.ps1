# Installs a copy of the Microsoft Store package signed with a throwaway certificate (ADR 0060), so CI can run what the
# Store will install. CI only: it makes the machine trust that certificate. Usage: store-check.ps1 <package.appx>
# Writes STORE_FAMILY (the package family name) and STORE_APP (the installed executable) to $GITHUB_ENV.
param([Parameter(Mandatory)][string]$Package)
$ErrorActionPreference = "Stop"
if (-not $env:CI) { throw "Only for CI: it adds a trusted certificate to this machine." }

$copy = Join-Path $env:RUNNER_TEMP "store-check.appx"
Copy-Item $Package $copy
$zip = [IO.Compression.ZipFile]::OpenRead($copy)
$reader = [IO.StreamReader]::new($zip.GetEntry("AppxManifest.xml").Open())
[xml]$manifest = $reader.ReadToEnd()
$reader.Dispose(); $zip.Dispose()
$identity = $manifest.Package.Identity

# Windows installs a package only when the certificate's subject is the manifest's publisher.
$cert = New-SelfSignedCertificate -Type Custom -Subject $identity.Publisher -KeyUsage DigitalSignature `
  -CertStoreLocation Cert:\CurrentUser\My -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")
$cer = Join-Path $env:RUNNER_TEMP "store-check.cer"
Export-Certificate -Cert $cert -FilePath $cer | Out-Null
Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" | Sort-Object FullName | Select-Object -Last 1
& $signtool sign /fd SHA256 /sha1 $cert.Thumbprint $copy
if ($LASTEXITCODE) { throw "signtool failed" }

Add-AppxPackage -Path $copy
$app = Get-AppxPackage $identity.Name
"Installed $($app.PackageFullName)"
"STORE_FAMILY=$($app.PackageFamilyName)" >> $env:GITHUB_ENV
"STORE_APP=$(Join-Path $app.InstallLocation 'app\Frameshell.exe')" >> $env:GITHUB_ENV
