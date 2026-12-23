[CmdletBinding()]
param(
    [string] $EnvironmentFile = '.env.deploy.local',
    [switch] $ValidateOnly
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$repoRoot = Split-Path -Parent $PSScriptRoot
$updated = $false
$previousImage = $null

function Read-DeploymentConfig {
    param([string] $Path)

    $keys = @(
        'AZURE_SUBSCRIPTION_ID', 'AZURE_RESOURCE_GROUP', 'AZURE_CONTAINER_APP',
        'AZURE_CONTAINER_NAME', 'AZURE_CONTAINER_REGISTRY', 'AZURE_IMAGE_REPOSITORY'
    )
    if (-not [IO.Path]::IsPathRooted($Path)) {
        $Path = Join-Path $repoRoot $Path
    }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw 'Deployment configuration is missing. Copy .env.deploy.example to .env.deploy.local and fill in the values.'
    }
    $config = @{}
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        $line = $line.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        if ($line -cnotmatch '^([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$') {
            throw 'Invalid deployment configuration line.'
        }
        $key, $value = $Matches[1], $Matches[2]
        if ($key -cnotin $keys) { throw 'Unknown deployment configuration key.' }
        if ($config.ContainsKey($key)) { throw 'Duplicate deployment configuration key.' }
        if ($value.StartsWith('"') -or $value.StartsWith("'")) {
            if ($value.Length -lt 2 -or $value[-1] -cne $value[0]) {
                throw 'Unmatched configuration quotes.'
            }
            $value = $value.Substring(1, $value.Length - 2)
        }
        if (-not $value -or $value -match '[<>{}$"''\s]' -or $value -match '(?i)placeholder|your[-_]|replace[-_]|changeme') {
            throw "Invalid or unfilled value for $key."
        }
        $config[$key] = $value
    }
    foreach ($key in $keys) {
        if (-not $config.ContainsKey($key)) { throw "Missing required deployment configuration key: $key." }
    }
    $guid = [guid]::Empty
    if (-not [guid]::TryParseExact($config.AZURE_SUBSCRIPTION_ID, 'D', [ref] $guid) -or $guid -eq [guid]::Empty) {
        throw 'Invalid subscription ID.'
    }
    if ($config.AZURE_RESOURCE_GROUP -notmatch '^[A-Za-z0-9_().-]{1,90}$' -or $config.AZURE_RESOURCE_GROUP.EndsWith('.')) {
        throw 'Invalid resource group name.'
    }
    foreach ($key in @('AZURE_CONTAINER_APP', 'AZURE_CONTAINER_NAME')) {
        if ($config[$key].Length -gt 32 -or $config[$key] -cnotmatch '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$') {
            throw "Invalid name for $key."
        }
    }
    if ($config.AZURE_CONTAINER_REGISTRY -cnotmatch '^[a-zA-Z0-9]{5,50}$') {
        throw 'Invalid registry name.'
    }
    if ($config.AZURE_IMAGE_REPOSITORY.Length -gt 255 -or
        $config.AZURE_IMAGE_REPOSITORY -cnotmatch '^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$') {
        throw 'Invalid image repository.'
    }
    return $config
}

function Invoke-AzJson {
    param([string[]] $Arguments)
    $operation = switch -Exact ("$($Arguments[0]) $($Arguments[1])") {
        'containerapp show' { 'az containerapp show' }
        'containerapp update' { 'az containerapp update' }
        'containerapp revision' { 'az containerapp revision show' }
        'acr show' { 'az acr show' }
        'acr build' { 'az acr build' }
        'acr repository' { 'az acr repository show' }
        default { 'az command' }
    }
    $global:LASTEXITCODE = 0
    try {
        $output = & az @Arguments --subscription $config.AZURE_SUBSCRIPTION_ID --output json 2>$null
    } catch {
        throw "$operation could not be executed."
    }
    if ($LASTEXITCODE -ne 0) { throw "$operation failed with exit code $LASTEXITCODE." }
    try {
        $result = $output | Out-String | ConvertFrom-Json -AsHashtable -ErrorAction Stop
        if ($result -isnot [System.Collections.IDictionary]) { throw 'Expected an object.' }
    } catch {
        throw "$operation returned invalid JSON."
    }
    return $result
}

function Invoke-Check {
    param([string[]] $Arguments)
    $global:LASTEXITCODE = 0
    try {
        & npm @Arguments *> $null
        if ($LASTEXITCODE -ne 0) { throw 'check failed' }
    } catch {
        throw "Local npm check failed: npm $($Arguments -join ' ')."
    }
}

function Get-App {
    Invoke-AzJson @('containerapp', 'show', '--resource-group', $config.AZURE_RESOURCE_GROUP, '--name', $config.AZURE_CONTAINER_APP)
}

function Get-Container {
    param($App)
    $containers = @($App.properties.template.containers | Where-Object { $_.name -ceq $config.AZURE_CONTAINER_NAME })
    if ($containers.Count -ne 1 -or -not $containers[0].image) { throw 'Configured container was not found uniquely or has no image.' }
    return $containers[0]
}

function ConvertTo-Canonical {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value -is [System.Collections.IDictionary]) {
        $result = [ordered]@{}
        foreach ($key in ($Value.Keys | Sort-Object -CaseSensitive)) {
            $result[$key] = ConvertTo-Canonical $Value[$key]
        }
        return $result
    }
    if ($Value -is [array]) {
        return ,@($Value | ForEach-Object { ConvertTo-Canonical $_ })
    }
    return $Value
}

function Get-Snapshot {
    param($App, [bool] $ExcludeImage)
    # Copy before removing the one permitted change; never mutate the captured response.
    $template = $App.properties.template | ConvertTo-Json -Depth 100 -Compress | ConvertFrom-Json -AsHashtable
    if ($ExcludeImage) {
        foreach ($container in $template.containers) {
            if ($container.name -ceq $config.AZURE_CONTAINER_NAME) { $null = $container.Remove('image') }
        }
    }
    $snapshot = @{
        identity = $App.identity
        location = $App.location
        tags = $App.tags
        environmentId = $App.properties.environmentId
        managedEnvironmentId = $App.properties.managedEnvironmentId
        workloadProfileName = $App.properties.workloadProfileName
        configuration = $App.properties.configuration
        template = $template
    }
    return (ConvertTo-Canonical $snapshot | ConvertTo-Json -Depth 100 -Compress)
}

try {
    $config = Read-DeploymentConfig $EnvironmentFile
    if ($ValidateOnly) {
        Write-Host 'Deployment configuration is valid.'
        return
    }
    Push-Location $repoRoot
    try {
        $before = Get-App
        if ($before.properties.configuration.activeRevisionsMode -cne 'Single') {
            throw 'Only Single revision mode is supported; no update was attempted.'
        }
        $container = Get-Container $before
        $previousImage = $container.image
        $endpoint = @($container.env | Where-Object { $_.name -ceq 'AZURE_OPENAI_ENDPOINT' })
        if ($endpoint.Count -ne 1 -or
            ([string]::IsNullOrWhiteSpace($endpoint[0].value) -and [string]::IsNullOrWhiteSpace($endpoint[0].secretRef))) {
            throw 'The container must have AZURE_OPENAI_ENDPOINT configured with a nonblank value or secretRef. Configure it separately before image-only deployment; this script does not change environment settings.'
        }
        if (-not $before.properties.latestRevisionName) { throw 'Cannot determine the current revision.' }
        $baseline = Get-Snapshot $before $false
        $nonImageBaseline = Get-Snapshot $before $true
        Write-Host 'Previous image retained in process memory for recovery.'

        $registry = Invoke-AzJson @('acr', 'show', '--name', $config.AZURE_CONTAINER_REGISTRY)
        $loginServer = $registry.loginServer
        if ($loginServer -isnot [string] -or $loginServer -cnotmatch '^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$' -or -not $loginServer.Contains('.')) {
            throw 'Registry returned an invalid login server.'
        }
        Invoke-Check @('run', 'build')
        Invoke-Check @('test')
        Invoke-Check @('run', 'format:check')
        $tag = 'release-' + [DateTime]::UtcNow.ToString('yyyyMMddHHmmss') + '-' + [guid]::NewGuid().ToString('N')
        $taggedImage = "$($config.AZURE_IMAGE_REPOSITORY):$tag"
        $build = Invoke-AzJson @('acr', 'build', '--registry', $config.AZURE_CONTAINER_REGISTRY, '--image', $taggedImage, '--file', 'Dockerfile', '--no-logs', '.')
        if ($build.status -cne 'Succeeded') { throw 'az acr build did not report a successful build; no update was attempted.' }
        $manifest = Invoke-AzJson @('acr', 'repository', 'show', '--name', $config.AZURE_CONTAINER_REGISTRY, '--image', $taggedImage)
        if ($manifest.digest -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Cannot resolve a valid built image digest.' }
        $image = "$loginServer/$($config.AZURE_IMAGE_REPOSITORY)@$($manifest.digest)"
        $current = Get-App
        if ($current.properties.latestRevisionName -cne $before.properties.latestRevisionName -or (Get-Snapshot $current $false) -cne $baseline) {
            throw 'Concurrent app configuration or revision drift detected; no update was attempted.'
        }
        $updated = $true
        $result = Invoke-AzJson @('containerapp', 'update', '--resource-group', $config.AZURE_RESOURCE_GROUP, '--name', $config.AZURE_CONTAINER_APP, '--container-name', $config.AZURE_CONTAINER_NAME, '--image', $image)
        $revision = $result.properties.latestRevisionName
        if (-not $revision -or $revision -ceq $before.properties.latestRevisionName) { throw 'Update did not identify a new revision.' }
        $ready = $false
        for ($attempt = 0; $attempt -lt 60; $attempt++) {
            $current = Get-App
            if ((Get-Snapshot $current $true) -cne $nonImageBaseline) { throw 'Non-image app settings changed after update.' }
            if ((Get-Container $current).image -cne $image -or $current.properties.latestRevisionName -cne $revision) {
                throw 'Image or revision changed unexpectedly after update.'
            }
            $rev = Invoke-AzJson @('containerapp', 'revision', 'show', '--resource-group', $config.AZURE_RESOURCE_GROUP, '--name', $config.AZURE_CONTAINER_APP, '--revision', $revision)
            if ($current.properties.latestReadyRevisionName -ceq $revision -and $rev.properties.active -eq $true -and
                $rev.properties.provisioningState -ceq 'Provisioned' -and $rev.properties.runningState -cin @('Running', 'RunningAtMaxScale') -and
                $rev.properties.healthState -ceq 'Healthy' -and $rev.properties.trafficWeight -eq 100) {
                $ready = $true
                break
            }
            Start-Sleep -Seconds 5
        }
        if (-not $ready) { throw 'Timed out waiting for the new revision to be healthy, ready, and receiving all traffic.' }
        $fqdn = $current.properties.configuration.ingress.fqdn
        if ($fqdn -isnot [string] -or $fqdn -cnotmatch '^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$' -or -not $fqdn.Contains('.')) {
            throw 'Endpoint validation unavailable: ingress has no valid HTTPS hostname.'
        }
        $url = "https://$fqdn"
        try {
            $response = Invoke-WebRequest -Uri "$url/api/bootstrap" -TimeoutSec 15 -MaximumRedirection 0
            if ($response.StatusCode -ne 200) { throw 'Unexpected status.' }
            $bootstrap = $response.Content | ConvertFrom-Json -AsHashtable
            if (-not @($bootstrap.scenarios | Where-Object { $_.id -ceq 'live-questions' }).Count) { throw 'Scenario missing.' }
        } catch {
            throw 'Endpoint validation failed or is inaccessible; access restrictions were not changed. Verify bootstrap from an allowed network.'
        }
        Write-Host "Deployment verified: $url"
    } finally {
        Pop-Location
    }
} catch {
    if ($updated) {
        Write-Warning 'An update was attempted; its state may have changed. Inspect the app and revision. The prior image was retained only in process memory; recover it from deployment history and perform an authorized image-only recovery if needed. No rollback was attempted.'
    }
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
