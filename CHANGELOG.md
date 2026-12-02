# Changelog

## Unreleased

### Changed

- pr-milestone requires a Codex AGREE comment on the current head only for release PRs (base main, head staging or release/*); no other PR has an audit rule. After the AGREE comment re-run the check (gh run rerun).
- metadata-guard asks for a reviewer only on release PRs and uses the org runner expression.

### Fixed

- Bound initial-release history to 500 commits, fail invalid release tags, and
  support explicit normalized legacy-version recovery with verified ancestry.
- Refuse all release writes when a live version milestone still has open issues or PRs.
- Prevent historical replay from creating or reopening a stale next patch.
- Repair milestone dates from valid deterministic release/tag timestamps.

### Added

- Explicit PR milestone target selection and enforcement; open PRs cannot target closed versions.
- Release publication, tag push, and manual recovery caller example.
- Offline regression coverage for release and milestone guard behavior.
