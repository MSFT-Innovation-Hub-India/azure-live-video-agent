import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const script = join(root, "scripts", "deploy.ps1");
const pwshAvailable =
  spawnSync(
    "pwsh",
    [
      "-NoLogo",
      "-NoProfile",
      "-Command",
      "exit [int]($PSVersionTable.PSVersion.Major -lt 7)",
    ],
    { timeout: 10000 },
  ).status === 0;
if (!pwshAvailable) {
  console.warn(
    "Skipping deployment tests: PowerShell 7 (pwsh) is unavailable.",
  );
}
const scratch: string[] = [];
const digest = `sha256:${"a".repeat(64)}`;
const config = [
  "AZURE_SUBSCRIPTION_ID='11111111-1111-4111-8111-111111111111'",
  'AZURE_RESOURCE_GROUP="demo-group"',
  "AZURE_CONTAINER_APP=demo-app",
  "AZURE_CONTAINER_NAME=demo-container",
  "AZURE_CONTAINER_REGISTRY=demoregistry",
  "AZURE_IMAGE_REPOSITORY=team/demo",
].join("\n");

function ps(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function run(
  content: string,
  options: {
    validate?: boolean;
    drift?: boolean;
    driftAfterUpdate?: boolean;
    missingEndpoint?: boolean;
    secretEndpoint?: boolean;
    multipleRevisions?: boolean;
    failBuild?: boolean;
    buildStatus?: "Failed" | "missing";
    invalidBuildJson?: boolean;
    runningState?: "RunningAtMaxScale" | "Degraded";
    failNpm?: boolean;
    endpointBlocked?: boolean;
    missingFile?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(root, ".deployment-test-"));
  scratch.push(dir);
  const envFile = join(dir, "config.env");
  const calls = join(dir, "calls.jsonl");
  const wrapper = join(dir, "wrapper.ps1");
  if (!options.missingFile) writeFileSync(envFile, content);
  const app = {
    identity: {
      type: "UserAssigned",
      userAssignedIdentities: { synthetic: {} },
    },
    location: "synthetic",
    tags: { owner: "test" },
    properties: {
      environmentId: "synthetic-environment",
      configuration: {
        activeRevisionsMode: options.multipleRevisions ? "Multiple" : "Single",
        ingress: {
          fqdn: "app.example.test",
          ipSecurityRestrictions: [
            { action: "Allow", ipAddressRange: "synthetic-range" },
          ],
          traffic: [{ latestRevision: true, weight: 100 }],
        },
        registries: [
          { server: "registry.example.test", identity: "synthetic" },
        ],
      },
      template: {
        containers: [
          {
            name: "demo-container",
            image: "registry.example.test/team/demo@sha256:old",
            env: options.missingEndpoint
              ? []
              : [
                  options.secretEndpoint
                    ? {
                        name: "AZURE_OPENAI_ENDPOINT",
                        secretRef: "endpoint-ref",
                      }
                    : {
                        name: "AZURE_OPENAI_ENDPOINT",
                        value: "https://example.test",
                      },
                ],
          },
        ],
        scale: { minReplicas: 1 },
      },
      latestRevisionName: "old-revision",
      latestReadyRevisionName: "old-revision",
    },
  };
  const wrapperText = `
$ErrorActionPreference = 'Stop'
$global:LASTEXITCODE = 0
$global:calls = ${ps(calls)}
$global:app = ${ps(JSON.stringify(app))} | ConvertFrom-Json -AsHashtable
$global:showCount = 0
$global:afterUpdate = $false
function global:az {
    Add-Content -LiteralPath $global:calls -Value (ConvertTo-Json -InputObject @($args) -Compress)
    $global:LASTEXITCODE = 0
    if ($args[0] -eq 'containerapp' -and $args[1] -eq 'show') {
        $global:showCount++
        if (${options.drift ? "$true" : "$false"} -and $global:showCount -eq 2) {
            $global:app.properties.template.scale.minReplicas = 2
        }
        if (${options.driftAfterUpdate ? "$true" : "$false"} -and $global:afterUpdate) {
            $global:app.properties.template.scale.minReplicas = 2
        }
        return ($global:app | ConvertTo-Json -Depth 100 -Compress)
    }
    if ($args[0] -eq 'acr' -and $args[1] -eq 'show') {
        Write-Error 'synthetic CLI warning' -ErrorAction Continue
        return '{"loginServer":"registry.example.test"}'
    }
    if ($args[0] -eq 'acr' -and $args[1] -eq 'build') {
        if (${options.failBuild ? "$true" : "$false"}) { $global:LASTEXITCODE = 4; return 'private-native-output' }
        if (${options.invalidBuildJson ? "$true" : "$false"}) { return 'private-invalid-json' }
        return '${options.buildStatus === "missing" ? "{}" : JSON.stringify({ status: options.buildStatus ?? "Succeeded" })}'
    }
    if ($args[0] -eq 'acr' -and $args[1] -eq 'repository') {
        return '{"digest":"${digest}"}'
    }
    if ($args[0] -eq 'containerapp' -and $args[1] -eq 'update') {
        $index = [array]::IndexOf($args, '--image')
        $global:app.properties.template.containers[0].image = $args[$index + 1]
        $global:app.properties.latestRevisionName = 'new-revision'
        $global:app.properties.latestReadyRevisionName = 'new-revision'
        $global:afterUpdate = $true
        return ($global:app | ConvertTo-Json -Depth 100 -Compress)
    }
    if ($args[0] -eq 'containerapp' -and $args[1] -eq 'revision') {
        return '{"properties":{"active":true,"provisioningState":"Provisioned","runningState":"${options.runningState ?? "Running"}","healthState":"Healthy","trafficWeight":100}}'
    }
    throw 'Unexpected az invocation.'
}
function global:npm {
    Add-Content -LiteralPath $global:calls -Value (ConvertTo-Json -InputObject @('npm') -Compress)
    $global:LASTEXITCODE = if (${options.failNpm ? "$true" : "$false"}) { 1 } else { 0 }
}
function global:Invoke-WebRequest {
    param($Uri, $TimeoutSec, $MaximumRedirection)
    if (${options.endpointBlocked ? "$true" : "$false"}) { throw 'blocked' }
    return @{ StatusCode = 200; Content = '{"scenarios":[{"id":"live-questions"}]}' }
}
function global:Start-Sleep { param($Seconds) }
& ${ps(script)} -EnvironmentFile ${ps(envFile)} ${options.validate ? "-ValidateOnly" : ""}
exit $LASTEXITCODE
`;
  writeFileSync(wrapper, wrapperText);
  const result = spawnSync(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-File", wrapper],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    },
  );
  let recorded: string[][] = [];
  try {
    recorded = readFileSync(calls, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line: string) => JSON.parse(line) as string[]);
  } catch {
    // No calls is expected when validation fails or -ValidateOnly is used.
  }
  return { ...result, calls: recorded };
}

afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!pwshAvailable)("image-only deployment", () => {
  it("validates quoted config without executing Azure or npm", () => {
    const result = run(`# synthetic\n\n${config}\n`, { validate: true });
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.stdout).not.toContain("11111111");
  });

  it("explains how to create a missing config without executing Azure", () => {
    const result = run(config, { missingFile: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(".env.deploy.example");
    expect(result.calls).toEqual([]);
  });

  it.each([
    config.replace("AZURE_CONTAINER_APP=demo-app\n", ""),
    config.replace("demo-app", "<app-name>"),
    `${config}\nAZURE_CONTAINER_APP=other-app`,
    `${config}\nUNKNOWN=value`,
    config.replace("team/demo", "../escape"),
    config.replace("demo-app", "$(Write-Output hacked)"),
    config.replace("11111111-1111-4111-8111-111111111111", "not-a-guid"),
  ])("rejects invalid config before Azure", (content) => {
    const result = run(content);
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([]);
  });

  it("builds and updates only the configured image and verifies the revision", () => {
    const result = run(config);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const azure = result.calls.filter((call) => call[0] !== "npm");
    expect(azure.every((call) => call.includes("--subscription"))).toBe(true);
    expect(result.calls.filter((call) => call[0] === "npm")).toHaveLength(3);
    const build = azure.find(
      (call) => call[0] === "acr" && call[1] === "build",
    );
    expect(build).toContain("--no-logs");
    const update = azure.find((call) => call[1] === "update");
    expect(update).toBeDefined();
    expect(update).toContain("--container-name");
    expect(update).toContain(`registry.example.test/team/demo@${digest}`);
    expect(update?.filter((item) => item.startsWith("--"))).toEqual([
      "--resource-group",
      "--name",
      "--container-name",
      "--image",
      "--subscription",
      "--output",
    ]);
    expect(
      azure.some((call) => call[1] === "revision" && call[2] === "show"),
    ).toBe(true);
    expect(result.stdout).toContain("https://app.example.test");
  });

  it("requires the separately configured runtime endpoint before building", () => {
    const result = run(config, { missingEndpoint: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("AZURE_OPENAI_ENDPOINT");
    expect(result.calls).toHaveLength(1);
  });

  it("accepts a secret reference for the separately configured runtime endpoint", () => {
    const result = run(config, { secretEndpoint: true });
    expect(result.status).toBe(0);
  });

  it("accepts a healthy revision running at maximum scale", () => {
    const result = run(config, { runningState: "RunningAtMaxScale" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Deployment verified");
  });

  it("does not accept an unhealthy revision running state", () => {
    const result = run(config, { runningState: "Degraded" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Timed out");
    expect(result.calls.filter((call) => call[1] === "revision")).toHaveLength(
      60,
    );
  }, 20000);

  it.each([{ buildStatus: "Failed" }, { buildStatus: "missing" }] as const)(
    "does not resolve a digest or update unless the build reports success: %o",
    (options) => {
      const result = run(config, options);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        "az acr build did not report a successful build",
      );
      expect(
        result.calls.some(
          (call) => call[1] === "repository" || call[1] === "update",
        ),
      ).toBe(false);
    },
  );

  it.each([
    [{ failBuild: true }, "az acr build failed with exit code 4"],
    [{ invalidBuildJson: true }, "az acr build returned invalid JSON"],
  ] as const)("reports a sanitized Azure failure: %o", (options, message) => {
    const result = run(config, options);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(message);
    expect(result.stdout + result.stderr).not.toContain("private-");
    expect(result.stdout + result.stderr).not.toContain("demoregistry");
    expect(result.calls.some((call) => call[1] === "update")).toBe(false);
  });

  it.each([
    { drift: true },
    { failBuild: true },
    { failNpm: true },
    { multipleRevisions: true },
  ])("stops before update on preflight/build failure: %o", (options) => {
    const result = run(config, options);
    expect(result.status).not.toBe(0);
    expect(result.calls.some((call) => call[1] === "update")).toBe(false);
  });

  it("detects non-image drift after an update", () => {
    const result = run(config, { driftAfterUpdate: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Non-image app settings changed");
    expect(result.stdout).toContain("No rollback was attempted");
  });

  it("reports blocked endpoint verification after update without altering ingress", () => {
    const result = run(config, { endpointBlocked: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Endpoint validation failed");
    expect(result.stdout).toContain("No rollback was attempted");
    expect(result.calls.filter((call) => call[1] === "update")).toHaveLength(1);
  });
});
