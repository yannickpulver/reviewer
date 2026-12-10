# reviewer

A local CLI that makes code reviews easier to digest. It fetches a GitHub PR or
GitLab MR diff, asks your **local Claude Code** instance to group related changes
together (pushing chores, string tweaks, and lockfile noise out of the way), and
serves an interactive review UI in your browser. The diff is shown right away
and the groups appear in the sidebar once Claude finishes. You leave inline
comments and submit them back as a single review.

Everything runs locally. The only network calls are the ones `gh`/`glab` already
make on your behalf.

![Reviewer UI — grouped sections in the sidebar, an architect review flag, the selected group's diff with an inline reviewer comment, and the submit bar](docs/screenshot.png?v=3)

## How it works

```
reviewer 42
 ├─ serve a local UI on a free 127.0.0.1 port + open the browser
 ├─ fetch diff + metadata via gh / glab
 ├─ parse the unified diff into a typed model
 ├─ show the diff right away, all changes in one group
 ├─ claude -p  →  groups {title, importance, summary, hunks[]}  (chunked for big diffs)
 │   (the UI swaps the groups in as soon as Claude finishes)
 ├─ ↑ / ↓ in a hunk header  →  loads the file and shows unchanged lines around it
 ├─ "Refresh"  →  re-diffs against your worktree (or the host) and carries
 │   the review over: groups, comments and findings keep their place
 └─ "Submit review"  →  posts batched inline comments via gh / glab
```

## Requirements

- Node 20+
- [`gh`](https://cli.github.com/) and/or [`glab`](https://gitlab.com/gitlab-org/cli),
  installed and authenticated
- [`claude`](https://claude.com/claude-code) CLI, logged in
- For the phone test (optional): `adb` for Android; Xcode and [`maestro`](https://maestro.dev) for iOS

## Install

### Homebrew

```bash
brew install yannickpulver/tap/reviewer
```

### From source

```bash
pnpm install
pnpm --dir ui install
pnpm build          # builds the UI then the CLI
```

## Usage

Run inside the repo with no argument to review the open PR/MR for the current
branch, pass a PR/MR number, or pass a full URL from anywhere:

```bash
reviewer                                              # current branch's PR/MR
reviewer 42
reviewer https://github.com/org/repo/pull/42
reviewer https://gitlab.com/group/sub/repo/-/merge_requests/13
```

Options:

| Flag         | Description                                  |
|--------------|----------------------------------------------|
| `--queue`    | Review every PR/MR requesting your review, one after another |
| `--no-architect` | Skip the Claude review, which otherwise starts with every review |
| `--no-ticket` | Skip the Jira ticket check |
| `--port <n>` | Bind a specific port (default: free port)    |
| `--no-open`  | Don't open the browser automatically         |
| `-h`         | Help                                         |

In the browser: each review opens on an **Overview** with the merge verdict and
the PR/MR description, including its images (loaded through `gh`/`glab`, so
private attachments work). The groups live in the sidebar:

- **Review**: the groups you have to read. The progress bar counts only these.
- **Optional**: lockfiles, snapshots, generated code, renames, copy. Folded away;
  open one only if you want to.

Lockfiles, snapshots and generated files are recognised by path, whatever Claude
says. A group that touches CI, migrations, permissions, build config or auth is
never optional, even when it is tiny.

Each group shows **What to check** (one or two points from Claude) and its files.
Tick a file as viewed, or press **Done** (`m`) to tick the whole group and jump to
the next one. Viewed is stored per hunk content: after a refresh or a new push,
only the hunks that changed open again.

| Key | Action |
|-----|--------|
| `m` | Done with this group, go to the next (on the overview: start) |
| `j` / `k` | Next / previous hunk |
| `v` | Toggle viewed on the file at the top |
| `r` | Refresh |
| `/` | Search |

Drafts, viewed hunks and the summary are saved on disk per PR/MR
(`~/.local/state/reviewer/reviews/`), so a reload, a crash or the next run picks
up where you left off. After you submit, the drafts are cleared; viewed stays.

### Picking up from the last run

What Claude found is saved next to it: the grouping, the Claude review with the
findings you adopted or dismissed, the ticket check and the phone test with its
screenshots. Start `reviewer` on the same PR again and it builds on that
instead of starting from zero.

```
same diff     ─▶ everything as it was, no Claude call
new commits   ─▶ groups carried over, Claude groups only new files
              ─▶ Claude review looks only at new hunks, old findings stay
                 (struck through when their line is gone)
              ─▶ ticket check runs again, starting from the last result
              ─▶ phone test marked "older commit"
```

The sidebar says **Picked up from your last run** with what changed since. The
rerun icons on the Claude review and the ticket check start from scratch.

Reviewed this PR before? A switch in the sidebar shows only what's new since
your last review: the hunks that weren't in the PR's diff back then, so a merge
of the base branch doesn't flood the view. Groups and drafts stay as they are,
and switching back brings the whole PR again (GitHub only).
Existing reviewer comments are shown inline (read-only). Hover a line and click the
comment icon to draft your own note. Click **Submit review** to post all comments at
once as a single review, choosing a verdict — **Comment**, **Approve**, or **Request
changes** — with an optional overall summary.

### Merge verdict

The Overview opens with the answer to "can this be merged?": **Ready to merge**,
**Ready to merge, with notes** or **Not ready to merge**, followed by the
reasons. Click a reason that names a file to jump to the line.

```
Claude review ─┐
Jira ticket   ─┤
CI, conflicts ─┼─▶ rules ─▶ verdict + reasons
open threads  ─┤
draft         ─┘
```

| Blocks the merge | Shown as a note |
|------------------|-----------------|
| **Important** finding | **Design** or **Convention** finding |
| Criterion **missing** or **partly** met | CI still running |
| Failing CI, conflicts with the base branch | Claude review or ticket check didn't run |
| Open review threads, draft | Host didn't report CI and conflicts |

Nits and pre-existing bugs leave the verdict alone, and so does a finding you
dismiss. A refresh updates it: findings whose line is gone drop out, and a
refetch from the host brings the latest CI results.

The submit dialog starts on the matching action: **Approve** when ready,
**Request changes** when a finding or a criterion blocks, **Comment** otherwise.

### Jira ticket check

If the branch name, title or description names a Jira ticket (`IES-1234`), the
Overview shows its acceptance criteria in the **Acceptance** card next to the
description: **met**, **partly**, **missing**, or **later**. Each criterion
carries its evidence: a chip with the line that covers it (click to jump) and,
after a phone test, the device and the screenshots of the steps that checked it.

```
branch / title / description ─▶ IES-1234 ─▶ acli: ticket + parent story + its subtasks
                                                   └─▶ claude: ACs vs. diff
```

The split into subtasks sets the scope. A `KMP:` subtask only needs the shared
logic: whatever the UI delivers is **later** and points at the Android/iOS
subtask. An `Android:` or `iOS:` subtask has to cover every criterion.

Started inside a checkout of the reviewed repo, the check also reads the code
around the diff. Before it marks a criterion **partly** or **missing**, it looks
the gap up itself, e.g. which screens open a sheet and which role sees them.

Needs the [Atlassian CLI](https://developer.atlassian.com/cloud/acli/), logged in
(`acli jira auth login`). Without it the section stays hidden.

### Phone test (Android and iOS)

Started inside a checkout of an app repo, the Acceptance card offers **Test on
device ▾** with Android and iOS (whichever the repo has). Claude builds the PR's
app, installs it on the running emulator, phone or simulator, clicks through
what the PR and its ticket change, and takes a screenshot of each check. The
screenshots show up while it works; at the end each one carries **ok**,
**issue** or **blocked** and one sentence, and sits under the criterion it
checked. Steps without a criterion are listed under **Also tested**. Click a
screenshot to see it large (← / → to flip through).

```
device ─▶ worktree at the PR head ─▶ claude -p (Bash, Read)
                                       ├─ build + install
                                       ├─ look, tap, type, screenshot
                                       └─ steps {title, status, note, shot}
```

| | Android | iOS |
|---|---|---|
| Device | first ready device in `adb devices` | first booted simulator |
| Build | `./gradlew :<app>:install<DevDebug>` | `xcodebuild` (Tuist: `tuist generate` first), `simctl install` |
| Look and tap | `uiautomator dump`, `input tap` | [`maestro`](https://maestro.dev) `hierarchy`, `tapOn` |
| Screenshot | `screencap` | `simctl io screenshot` |

Both platforms can run at the same time; one device runs one test at a time.
The build runs in a worktree at the PR head, unless your checkout is already
there. The screenshots stay with the review, so the next run still shows them. Gitignored files the build needs (`local.properties`,
`google-services.json`) Claude copies from your checkout. Test accounts it
looks for in README, `CLAUDE.md` and `.env.example`; without one, the checks
behind the login are **blocked**.

Claude gets an unrestricted shell for this, so only start it on PRs whose code
you'd build yourself.

### Claude review and project conventions

The **Claude review** starts with every review and looks at the diff
independently (skip it with `--no-architect`, then start it from the sidebar). Started inside a checkout of the reviewed repo, Claude also reads
the project with read-only tools (`Read`, `Grep`, `Glob`), starting with
`CLAUDE.md`/`AGENTS.md` and comparable files. Code that doesn't follow the
project's way gets a **Convention** finding that names the file showing how
it's done. The checkout can be on any branch. Questions about code outside the
diff (callers, navigation, guards) Claude answers itself instead of asking you
to check.

Findings, fixes and ticket notes follow a short writing guide taken from the AWL
`human-writing` skill: one or two plain sentences with what goes wrong and the
fix, nothing the reader can see in the code anyway.

Claude also judges the project's stage (version, release tags, changelog, store
metadata) and shows it under the review. Backward compatibility, like old
cached data or old app versions, only counts once the product is released.

### Reviewing a queue

`reviewer --queue` (or `a` in the picker) opens every open PR/MR that requests
your review on one page. A column on the left lists them, with the merge verdict
(Ready, Notes, Blocked) and how many lines there are to read and to skim. Fold
it down to the PR numbers when you need the width. The first one shows up right
away, and the next ones fetch and group in the background while you review.
After submitting, **Next review** jumps to the next one still waiting.
Stacked PRs/MRs come bottom-first, with the ones built on top right after.
Drafts stay put when you switch between PRs.

### Refreshing a review

Fixed something while reviewing? Hit the refresh icon in the sidebar (or press
`r`) instead of starting over. If the PR's branch is checked out, the diff is
recomputed from your worktree, so **unpushed** changes show up immediately;
otherwise it refetches from the host and picks up newly pushed commits.

The existing review moves onto the new diff without another Claude call:
unchanged hunks keep their group, changed ones stay in the group their file was
already in, anything from a file that wasn't under review lands in a **Local
changes** group. Drafted comments follow their lines, and architect findings
whose line is gone are struck through as *may be fixed* rather than dropped.
Inline comments can't be submitted while the diff includes unpushed commits —
push first, then refresh.

## Development

```bash
pnpm test           # unit tests (diff parser, host detection, grouping)
pnpm typecheck

# Run the UI against a running reviewer server with hot reload:
pnpm dev <pr>       # terminal 1 — starts CLI + API
pnpm --dir ui dev   # terminal 2 — Vite dev server, proxies /api to the CLI
```

## Architecture

| Module    | Responsibility                                                   |
|-----------|------------------------------------------------------------------|
| `diff/`   | parse a unified diff into a typed `File/Hunk/Line` model (pure)  |
| `host/`   | detect github/gitlab; fetch diff + metadata; post the review     |
| `group/`  | build the prompt, call `claude -p`, validate, chunk + merge      |
| `refresh/`| re-diff against the worktree; carry groups/comments/findings over |
| `server/` | Hono server: `GET/POST /api/review`, serve the built UI          |
| `ui/`     | React + Tailwind + shadcn review interface                       |

If Claude is unavailable or returns unusable output, the tool falls back to a
single "All changes" group so it still works.

See [PLAN.md](./PLAN.md) for the full design.
