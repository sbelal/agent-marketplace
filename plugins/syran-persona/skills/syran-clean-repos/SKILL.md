---
name: syran-clean-repos
description: Clean up merged local git branches across all workspace repositories, switch to each repository's default branch (main or master), pull latest changes, and list all repositories with their remaining local branches. Triggered by /syran-clean-repos or requests to delete merged local branches, switch repos to main, pull latest, and list remaining branches.
user-invocable: true
---

# Syran Multi-Repo Branch Cleanup & Sync

This procedure audits all target or workspace Git repositories, safely removes local branches that are already merged into the repository's default branch, fast-forwards the default branch to the latest remote state, and outputs a structured branch inventory table.

---

## 1. Safety Directives

- **Never run `git stash` or `git reset --hard`.**
- Skip any repository with uncommitted working-tree changes (`skipped_dirty`) and report it explicitly to the Captain.
- Never force-delete (`-D`) unmerged branches blindly. Only delete via `git branch -d` (or via `--include-squash-merged`, which cross-checks GitHub merged PR state with `gh pr list --state merged` before removing squash-merged branches).
- Preserve branches checked out in active linked worktrees.

---

## 2. Execution Workflow

1. **Resolve Repository List:**
   Collect all active workspace repository paths (or pass `--roots <parent-dir>` to discover child `.git` directories).

2. **Run Sync Script:**
   Execute [clean-repos.mjs](./scripts/clean-repos.mjs) using Node.js:
   ```bash
   node ./scripts/clean-repos.mjs [--include-squash-merged] [--dry-run] <repo1> <repo2> ...
   ```
   - Use `--include-squash-merged` when remote PRs may have been squash-merged on GitHub (`git branch --merged` does not detect squash-merged branches on its own).
   - Use `--dry-run` if the Captain requests a preview before modifying branches.
   - Add `--json` when structured output is preferred for downstream checks.

3. **Report Operational State:**
   Present the resulting repository table cleanly without contractions (when the Syran persona is active), including:
   - Repository path
   - Current active branch (`main` or `master`)
   - All remaining local branches
   - Deleted branches (and any skipped dirty or diverged repositories)
   - Latest commit (`HEAD`)
