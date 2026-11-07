# cw-cockpit development instructions

Read [CLAUDE.md](CLAUDE.md) for repository constraints, implementation pitfalls,
and the required quality gate. Those project rules also apply to agents using
this file.

## Interface development and review

Read [DESIGN.md](DESIGN.md) before planning, implementing, or reviewing changes
to interface layout, styling, navigation, interactions, or user-facing status.
Treat its principles and review checklist as acceptance criteria. This includes
small additions to existing screens, not only redesigns.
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
