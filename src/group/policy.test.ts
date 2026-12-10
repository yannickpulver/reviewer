import { describe, expect, it } from "vitest";
import type { DiffFile } from "../diff/types.js";
import { applyReviewPolicy, noiseReason, riskReason } from "./policy.js";

const file = (path: string, hunks = 1): DiffFile => ({
  path,
  oldPath: path,
  status: "modified",
  binary: false,
  hunks: Array.from({ length: hunks }, (_, i) => ({
    id: `H${i}`,
    header: "",
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    lines: [],
  })),
});

describe("noiseReason / riskReason", () => {
  it("recognises lockfiles, snapshots and generated code", () => {
    expect(noiseReason("pnpm-lock.yaml")).toBe("Lockfile");
    expect(noiseReason("iosApp/Podfile.lock")).toBe("Lockfile");
    expect(noiseReason("src/__snapshots__/a.test.ts.snap")).toBe("Snapshot");
    expect(noiseReason("lib/model.g.dart")).toBe("Generated");
    expect(noiseReason("src/app.ts")).toBeNull();
  });

  it("flags files where a small diff is dangerous", () => {
    expect(riskReason(".github/workflows/ci.yml")).toBe("CI config");
    expect(riskReason("db/migrations/0042_users.sql")).toBe("Migration");
    expect(riskReason("app/src/main/AndroidManifest.xml")).toBe("Permissions");
    expect(riskReason("app/build.gradle.kts")).toBe("Build config");
    expect(riskReason("shared/data/AuthRepository.kt")).toBe("Security");
    expect(riskReason("ui/AuthorBadge.tsx")).toBeNull();
    expect(riskReason("src/app.ts")).toBeNull();
  });
});

describe("applyReviewPolicy", () => {
  const files = [file("src/cache.ts", 2), file("pnpm-lock.yaml"), file(".github/workflows/ci.yml"), file("README.md")];

  it("moves noise hunks into an optional group, wherever Claude put them", () => {
    const g = applyReviewPolicy(
      {
        groups: [{ title: "Cache", importance: "high", summary: "", hunks: ["src/cache.ts:H0", "pnpm-lock.yaml:H0"] }],
        ungrouped: ["src/cache.ts:H1"],
      },
      files,
    );
    expect(g.groups.map((x) => [x.title, x.optional, x.hunks])).toEqual([
      ["Cache", undefined, ["src/cache.ts:H0"]],
      ["Lockfiles", "Lockfile", ["pnpm-lock.yaml:H0"]],
    ]);
    expect(g.ungrouped).toEqual(["src/cache.ts:H1"]);
  });

  it("never lets a risky file stay optional", () => {
    const g = applyReviewPolicy(
      {
        groups: [
          { title: "Chores", importance: "low", summary: "", optional: "Formatting", hunks: [".github/workflows/ci.yml:H0", "README.md:H0"] },
        ],
        ungrouped: [],
      },
      files,
    );
    expect(g.groups[0]).toMatchObject({ title: "Chores", importance: "medium", checks: ["Touches ci config: ci.yml"] });
    expect(g.groups[0]!.optional).toBeUndefined();
  });

  it("drops groups that only held noise and sorts optional groups last", () => {
    const g = applyReviewPolicy(
      {
        groups: [
          { title: "Copy", importance: "low", summary: "", optional: "Copy", hunks: ["README.md:H0"] },
          { title: "Deps", importance: "medium", summary: "", hunks: ["pnpm-lock.yaml:H0"] },
          { title: "Cache", importance: "medium", summary: "", hunks: ["src/cache.ts:H0", "src/cache.ts:H1"] },
        ],
        ungrouped: [],
      },
      files,
    );
    expect(g.groups.map((x) => x.title)).toEqual(["Cache", "Copy", "Lockfiles"]);
  });
});
