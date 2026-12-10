import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Runner } from "../util/exec.js";
import { appPlatforms, parsePhoneTest, phoneArgs, pickDevice } from "./phoneTest.js";

describe("parsePhoneTest", () => {
  const shots = new Set(["01-start.png", "02-empty-list.png", "03-extra.png"]);

  it("keeps valid steps and only screenshots that exist", () => {
    const test = parsePhoneTest(
      {
        summary: "2 checks, empty state wrong",
        steps: [
          { title: "Start screen", status: "ok", note: "Shows the list.", shot: "01-start.png", ac: "AC1" },
          { title: "Empty list", status: "issue", note: "Old text.", shot: "/tmp/x/02-empty-list.png" },
          { title: "Login", status: "weird", note: "", shot: "../../etc/passwd" },
          { status: "ok" },
        ],
      },
      "Pixel 8 (emulator-5554)",
      shots,
    );
    expect(test.device).toBe("Pixel 8 (emulator-5554)");
    expect(test.summary).toBe("2 checks, empty state wrong");
    expect(test.steps.slice(0, 3)).toEqual([
      { title: "Start screen", status: "ok", note: "Shows the list.", shot: "01-start.png", ac: "AC1" },
      { title: "Empty list", status: "issue", note: "Old text.", shot: "02-empty-list.png" },
      { title: "Login", status: "issue", note: "" },
    ]);
  });

  it("adds screenshots Claude didn't mention", () => {
    const test = parsePhoneTest({ steps: [{ title: "Start", status: "ok", note: "", shot: "01-start.png" }] }, "d", shots);
    expect(test.steps.map((s) => s.shot)).toEqual(["01-start.png", "02-empty-list.png", "03-extra.png"]);
    expect(test.steps[2]!.title).toBe("extra");
  });

  it("tallies a summary when Claude gives none", () => {
    expect(parsePhoneTest({ steps: [{ title: "A", status: "blocked", note: "" }] }, "d", new Set()).summary).toBe(
      "1 of 1 steps need a look",
    );
  });
});

describe("pickDevice", () => {
  it("takes the first ready device with its model", async () => {
    const run: Runner = async (_cmd, args) => ({
      stdout: args[0] === "devices"
        ? "List of devices attached\nemulator-5556\toffline\nemulator-5554\tdevice\n\n"
        : "Pixel 8\n",
      stderr: "",
    });
    expect(await pickDevice("android", run)).toEqual({ serial: "emulator-5554", label: "Pixel 8 (emulator-5554)" });
  });

  it("fails clearly without a device", async () => {
    const run: Runner = async () => ({ stdout: "List of devices attached\n\n", stderr: "" });
    await expect(pickDevice("android", run)).rejects.toThrow(/No Android device/);
  });
});

describe("phoneArgs", () => {
  it("gives Claude a shell and the file tools", () => {
    const args = phoneArgs();
    expect(args[args.indexOf("--tools") + 1]).toBe("Bash,Read,Grep,Glob");
    expect(args.slice(-2)).toEqual(["--allowedTools", "Bash,Read,Grep,Glob"]);
  });
});

describe("pickDevice ios", () => {
  it("takes a booted simulator on the newest runtime", async () => {
    const run: Runner = async () => ({
      stdout: JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [{ udid: "A", name: "iPhone 17 Pro", state: "Booted" }],
          "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
            { udid: "B", name: "iPhone 18", state: "Shutdown" },
            { udid: "C", name: "iPhone 18 Pro", state: "Booted" },
          ],
        },
      }),
      stderr: "",
    });
    expect(await pickDevice("ios", run)).toEqual({ serial: "C", label: "iPhone 18 Pro (iOS 27.2)" });
  });

  it("doesn't repeat a runtime the name already carries", async () => {
    const run: Runner = async () => ({
      stdout: JSON.stringify({
        devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [{ udid: "C", name: "iPhone 18 Pro (iOS 27.2)", state: "Booted" }] },
      }),
      stderr: "",
    });
    expect((await pickDevice("ios", run)).label).toBe("iPhone 18 Pro (iOS 27.2)");
  });

  it("fails clearly without a booted simulator", async () => {
    const run: Runner = async () => ({ stdout: JSON.stringify({ devices: {} }), stderr: "" });
    await expect(pickDevice("ios", run)).rejects.toThrow(/No booted iOS simulator/);
  });
});

describe("appPlatforms", () => {
  const repo = (files: string[]) => {
    const root = mkdtempSync(join(tmpdir(), "phone-"));
    for (const f of files) {
      mkdirSync(join(root, f, ".."), { recursive: true });
      if (f.endsWith("/")) mkdirSync(join(root, f));
      else writeFileSync(join(root, f), "");
    }
    return root;
  };

  it("finds Android and an iOS app one folder down", () => {
    expect(appPlatforms(repo(["settings.gradle.kts", "iosApp/App.xcodeproj/"]))).toEqual(["android", "ios"]);
  });

  it("finds a Tuist manifest", () => {
    expect(appPlatforms(repo(["iosApp/Project.swift"]))).toEqual(["ios"]);
  });

  it("finds the apps of a monorepo two folders down", () => {
    expect(appPlatforms(repo(["backend/Program.cs", "app/settings.gradle.kts", "app/iosApp/Project.swift"]))).toEqual([
      "android",
      "ios",
    ]);
  });

  it("finds nothing in a web repo", () => {
    expect(appPlatforms(repo(["package.json", "src/index.ts"]))).toEqual([]);
  });
});
