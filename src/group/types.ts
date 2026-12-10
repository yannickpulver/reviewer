export type Importance = "high" | "medium" | "low";

export interface Group {
  title: string;
  importance: Importance;
  summary: string;
  /**
   * Set when the group is low-signal and only worth a skim, e.g. "Lockfile" or
   * "Rename only". Optional groups don't count towards review progress.
   */
  optional?: string;
  /** One or two concrete things to check in this group. */
  checks?: string[];
  /** Hunk refs ("file:Hn") belonging to this group */
  hunks: string[];
}

export interface Grouping {
  groups: Group[];
  /** Hunk refs not assigned to any group */
  ungrouped: string[];
}
