import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "./parse.js";
import { renderDiff } from "./render.js";

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 const a = 1;
+const safe = value();
 const b = 2;
-const c = 3;
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+const fresh = 1;
+const also = 2;
diff --git a/src/old.ts b/src/old.ts
deleted file mode 100644
--- a/src/old.ts
+++ /dev/null
@@ -1,1 +0,0 @@
-gone
diff --git a/src/from.ts b/src/to.ts
rename from src/from.ts
rename to src/to.ts
--- a/src/from.ts
+++ b/src/to.ts
@@ -1,1 +1,1 @@
-x
+y`;

describe("renderDiff", () => {
  it("renders parsed files (modified, added, deleted, renamed) back to a diff that parses the same", () => {
    const files = parseUnifiedDiff(DIFF).files;
    expect(parseUnifiedDiff(renderDiff(files)).files).toEqual(files);
  });
});
