# cw-cockpit development instructions

Read [CLAUDE.md](CLAUDE.md) for repository constraints, implementation pitfalls,
and the required quality gate. Those project rules also apply to agents using
this file.

## Interface development and review

Read [DESIGN.md](DESIGN.md), [ARCHITECTURE.md](ARCHITECTURE.md) and
[UX-CONVENTIONS.md](UX-CONVENTIONS.md) before planning, implementing, or
reviewing changes to interface layout, styling, navigation, interactions, or
user-facing status. Treat DESIGN.md's principles and review checklist and the
conventions as acceptance criteria. This includes small additions to existing
screens, not only redesigns.

Then follow the change loop in
[.claude/skills/ui-change/SKILL.md](.claude/skills/ui-change/SKILL.md). It is a
plain file: restate the request as acceptance criteria, reuse before inventing,
write the e2e flow first, read the screenshots from `pnpm test:e2e`, run
`scripts/ci-local.sh`, and report what was and was not verified. Reviews can use
the checklist in [.claude/agents/ux-reviewer.md](.claude/agents/ux-reviewer.md).
- Explain significant design choices through user tasks and the applicable
  principle; “clean,” “modern,” and personal taste are insufficient rationale.
- Reuse existing components, terminology, and visual roles. Extend shared rules
  when needed instead of adding isolated styling conventions.
- Verify affected flows in the rendered interface, including keyboard use and
  desktop/phone layouts where applicable. Report what was checked and any
  unverified behavior; code inspection alone does not establish usability or
  accessibility conformance.
- In review, identify concrete task failures and accessibility or consistency
  problems. Separate blocking problems from optional aesthetic preferences.
