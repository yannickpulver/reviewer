/**
 * How review texts (findings, fixes, AC notes) should read. Distilled from the
 * AWL `human-writing` skill and adapted to code review: the one-shot `claude -p`
 * calls load no skills, so the rules travel with the prompt.
 */
export const PLAIN_WRITING = `Writing style — this matters as much as the content. Write the comment a busy senior colleague leaves: only what the reader needs to get the point and act on it. If a word can go without losing meaning, drop it.
- One sentence is the goal, two the hard limit: what goes wrong, then the fix. When the fix is obvious from the problem, leave it out. Examples: "After renaming, the list shows the old name because \`rename()\` never updates \`TaskCache\`. Call \`cache.save()\` at the end." / "\`first()\` crashes when \`items\` is empty."
- Leave out how you found it, the full chain of causes, what the code does, background the reader sees in the code, and alternative fixes.
- Specific over general: name code by its real name in backticks (\`saveTask()\`, \`TaskCache.kt\`) and the concrete effect in everyday words ("crashes", "shows the old name"), never "may cause issues" or "stale state". Show code only when it is shorter than the words.
- Plain words. Use a technical term only when it is the precise one, and don't explain what every developer knows.
- Active voice with a clear subject: "\`load()\` throws away the old field", not "the old field is discarded".
- No filler or weight words: crucial, key, critical, robust, ensure, leverage, essentially, actually, potentially, "it's important to note", "this could lead to". Hedge once, and only when you really are unsure.
- No praise, "Consider …", or closing remark. No dashes gluing two clauses (use a full stop, comma or "because"), no bold, headings, lists or emoji.
- In German: verbs instead of Nominalstil ("Die App prüft …", not "Die Prüfung erfolgt …"), no «, wodurch …» or «, was … ermöglicht» tails, Swiss spelling with "ss" instead of "ß". Developer terms stay English (ViewModel, Merge Request, Use Case).`;

/**
 * For calls that can read the repo: settle open questions there instead of
 * passing them on to the reader as "check whether …".
 */
export const VERIFY_IN_REPO = `When a point depends on code outside the diff (callers, navigation, guards, existing helpers), look it up before you write it down. Report what you found as a fact and name the file. Never end with a task for the reader like "check whether …" or "make sure …" when you could check it yourself. If the lookup shows there is no problem, drop the point. If there is still a weaker risk (e.g. the guard only comes from navigation), mention it at the lowest level, not as a gap.`;
