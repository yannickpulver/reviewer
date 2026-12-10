import type { DiffFile } from "./types.js";

/**
 * Turn parsed files back into unified diff text, e.g. to hand Claude only part
 * of a diff. Hunk headers keep their line numbers, so findings on the result
 * point at the same lines as in the whole diff. Binary files are left out.
 */
export function renderDiff(files: DiffFile[]): string {
  const out: string[] = [];
  for (const f of files) {
    if (f.binary || f.hunks.length === 0) continue;
    out.push(`diff --git a/${f.oldPath} b/${f.path}`);
    if (f.status === "added") out.push("new file mode 100644");
    if (f.status === "deleted") out.push("deleted file mode 100644");
    if (f.status === "renamed") out.push(`rename from ${f.oldPath}`, `rename to ${f.path}`);
    out.push(f.status === "added" ? "--- /dev/null" : `--- a/${f.oldPath}`);
    out.push(f.status === "deleted" ? "+++ /dev/null" : `+++ b/${f.path}`);
    for (const h of f.hunks) {
      out.push(h.header);
      for (const l of h.lines) out.push((l.type === "add" ? "+" : l.type === "del" ? "-" : " ") + l.content);
    }
  }
  return out.join("\n");
}
