import { describe, expect, it } from "vitest";
import type { PhoneRun } from "../types";
import { acKey, stepsByCriterion } from "./acceptance";

describe("acKey", () => {
  it("matches the ways tickets and Claude write the same criterion", () => {
    expect(acKey("AC1")).toBe(acKey("ac 1"));
    expect(acKey("AC-1")).toBe("1");
    expect(acKey("AK 2.1")).toBe("2.1");
    expect(acKey("3")).toBe("3");
    expect(acKey("Login")).toBe("login");
  });
});

describe("stepsByCriterion", () => {
  const run = (platform: PhoneRun["platform"], steps: { ac?: string; shot?: string }[]): PhoneRun => ({
    platform,
    status: "done",
    run: 1,
    shots: [],
    result: { device: "", summary: "", steps: steps.map((s, i) => ({ title: `s${i}`, status: "ok", note: "", ...s })) },
  });

  it("files steps under their criterion and keeps the rest apart", () => {
    const { byId, other } = stepsByCriterion(
      [
        run("android", [{ shot: "a.png" }, { ac: "AC1", shot: "b.png" }, { ac: "AC9" }]),
        run("ios", [{ ac: "ac 1", shot: "c.png" }]),
      ],
      ["1", "AC2", undefined],
    );
    expect(byId.get("1")?.map((s) => [s.platform, s.shot, s.shotIndex])).toEqual([
      ["android", "b.png", 1],
      ["ios", "c.png", 0],
    ]);
    expect(other.map((s) => s.title)).toEqual(["s0", "s2"]);
  });
});
