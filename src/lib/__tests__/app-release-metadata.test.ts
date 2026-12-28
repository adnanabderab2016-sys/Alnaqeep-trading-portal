import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_RELEASE } from "../app-release";

const root = process.cwd();
const gradle = readFileSync(resolve(root, "android/app/build.gradle"), "utf8");
const workflowCandidates = [
  resolve(root, ".github/workflows/android-release.yml"),
  resolve(root, ".github/reference-workflows/android-release.yml"),
];
const workflowPath = workflowCandidates.find((path) => existsSync(path));
const workflow = workflowPath ? readFileSync(workflowPath, "utf8") : null;

describe("Android release metadata consistency", () => {
  it("matches the Android application id", () => {
    expect(gradle).toContain(`applicationId "${APP_RELEASE.packageId}"`);
    if (workflow) expect(workflow).toContain(`EXPECTED_PACKAGE: ${APP_RELEASE.packageId}`);
  });

  it("matches versionName and versionCode across source and workflow", () => {
    expect(gradle).toContain(`versionName "${APP_RELEASE.versionName}"`);
    expect(gradle).toMatch(
      new RegExp(`versionCode\\s+${APP_RELEASE.versionCode}\\b`),
    );
    if (workflow) {
      expect(workflow).toContain(
        `EXPECTED_VERSION_NAME: "${APP_RELEASE.versionName}"`,
      );
      expect(workflow).toContain(
        `EXPECTED_VERSION_CODE: "${APP_RELEASE.versionCode}"`,
      );
    }
  });
});
