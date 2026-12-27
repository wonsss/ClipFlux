import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { takeBuildNumber } from "./build-number";
import { requireReleaseVersion } from "./lib";
import { syncDirectoryInPlace } from "./sync-directory";

const projectRoot = resolve(import.meta.dir, "..");
const buildOutput = resolve(projectRoot, "apps/extension/.output/chrome-mv3");
const distributionOutput = resolve(projectRoot, "dist/chrome-extension");

const packageJson = JSON.parse(await readFile(resolve(projectRoot, "package.json"), "utf8")) as { version?: unknown };
const releaseVersion = requireReleaseVersion(packageJson.version);
const buildNumber = await takeBuildNumber(resolve(projectRoot, ".build-number"));
const version = `${releaseVersion}.${buildNumber}`;

const build = Bun.spawn(
  ["pnpm", "--filter", "@local-downloader/extension", "build"],
  {
    cwd: projectRoot,
    env: { ...process.env, LOCAL_DOWNLOADER_EXTENSION_VERSION: version },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  },
);

const exitCode = await build.exited;

if (exitCode !== 0) {
  process.exit(exitCode);
}

await mkdir(resolve(projectRoot, "dist"), { recursive: true });
await syncDirectoryInPlace(buildOutput, distributionOutput);

console.log(`Extension ${version} ready: ${distributionOutput}`);
