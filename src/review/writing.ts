/**
 * How review texts (findings, fixes, AC notes) should read. Distilled from the
 * AWL `human-writing` skill and adapted to code review: the one-shot `claude -p`
 * calls load no skills, so the rules travel with the prompt.
 */
export const PLAIN_WRITING = `Writing style — this matters as much as the content. A developer reads these between other tasks, often someone who didn't write the code:
- Start with what goes wrong for the person using the app, in everyday words: "The list keeps showing the old name until you reload" beats "stale state after mutation". Then say when it happens.
- Plain words over jargon. If a technical term is the only precise word (race condition, idempotent, recomposition), explain it in the same sentence. Name code by its real name in backticks (\`saveTask()\`, \`TaskCache.kt\`) instead of describing it.
- One point per sentence, short sentences, active voice with a clear subject: "\`load()\` throws away the old field", not "the old field is discarded during loading".
- Short beats complete. Hard limit: three sentences. Aim for two: what goes wrong for the user and the cause in one, the fix as an instruction in the next. Example: "After renaming, the list keeps the old name because \`rename()\` never updates \`TaskCache\`. Call \`cache.save()\` at the end of \`rename()\`." Name only the code the reader needs to find the spot; skip the full chain of how it happens and alternative fixes. Show code only when it is shorter than the words, inline in backticks.
- Leave out words that only add weight or doubt: crucial, key, critical, robust, ensure, leverage, essentially, actually, potentially, "it's important to note", "might potentially". Hedge once, and only when you really are unsure.
- No dashes gluing two clauses: use a full stop, a comma, "because" or "so". No bold, headings, lists, emoji, praise, "Consider …", or a closing summary.
- In German: verbs instead of Nominalstil ("Die App prüft …", not "Die Prüfung erfolgt …"), no «, wodurch …» or «, was … ermöglicht» tails, Swiss spelling with "ss" instead of "ß". Developer terms stay English (ViewModel, Merge Request, Use Case).`;

/**
 * For calls that can read the repo: settle open questions there instead of
 * passing them on to the reader as "check whether …".
 */
export const VERIFY_IN_REPO = `When a point depends on code outside the diff (callers, navigation, guards, existing helpers), look it up before you write it down. Report what you found as a fact and name the file. Never end with a task for the reader like "check whether …" or "make sure …" when you could check it yourself. If the lookup shows there is no problem, drop the point. If there is still a weaker risk (e.g. the guard only comes from navigation), mention it at the lowest level, not as a gap.`;
