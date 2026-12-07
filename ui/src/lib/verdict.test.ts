import { describe, it, expect } from "vitest";
import type { MergeLevel, MergeReason } from "../types";
import { suggestedAction } from "./verdict";

const verdict = (level: MergeLevel, reasons: MergeReason[] = []) => ({ level, reasons, waiting: [] });
const reason = (kind: MergeReason["kind"], blocking: boolean): MergeReason => ({ kind, blocking, text: "" });

describe("suggestedAction", () => {
  it("approves a ready PR", () => {
    expect(suggestedAction(verdict("ready"))).toBe("approve");
  });

  it("requests changes when a finding or criterion blocks", () => {
    expect(suggestedAction(verdict("blocked", [reason("finding", true)]))).toBe("request_changes");
    expect(suggestedAction(verdict("blocked", [reason("ci", true), reason("criterion", true)]))).toBe(
      "request_changes",
    );
  });

  it("comments when only CI, conflicts or threads block", () => {
    expect(
      suggestedAction(verdict("blocked", [reason("ci", true), reason("conflicts", true), reason("finding", false)])),
    ).toBe("comment");
  });

  it("comments on notes, pending or no verdict", () => {
    expect(suggestedAction(verdict("notes", [reason("finding", false)]))).toBe("comment");
    expect(suggestedAction(verdict("pending"))).toBe("comment");
    expect(suggestedAction(null)).toBe("comment");
  });
});
