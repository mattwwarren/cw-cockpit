# Interface design guidelines

## Purpose

Help the operator see what needs attention, understand what is happening, and
act without losing their place. cw-cockpit is an operational interface for
agent sessions, terminals, workspace launching, and queue activity.

These guidelines govern usability and consistency without prescribing a theme.
Preserve established visual conventions unless a task justifies changing them.
The accessibility baseline is WCAG 2.2 AA; the interaction baseline is Nielsen's
usability heuristics. These are targets for implementation and evaluation, not
a claim that the current application already conforms.

## Design principles

### Make importance visible

- Give requests for operator input, failures, and meaningful exceptions more
  prominence than routine progress and metadata.
- Use a clear hierarchy of primary content, supporting context, and actions.
  Avoid making every row, border, badge, or button compete for attention.
- Use color consistently by semantic role. Pair status colors with readable
  labels or other cues; color alone must not carry meaning.
- Make the next useful action apparent in context.

### Group related information and support scanning

- Keep a session's identity, status, and relevant actions close together. Use
  proximity and spacing to communicate grouping before adding containers.
- Align comparable information and use a consistent field order across rows.
- Use a small, deliberate set of typography sizes, weights, and spacing values.
  Reuse shared CSS variables and component styles; introduce shared roles when
  existing ones cannot express a needed distinction.
- Choose density by task. Keep terminals and session lists efficient to scan
  while retaining readable text and usable controls. Do not solve overflow by
  shrinking text indefinitely.
- Let long names and paths wrap, truncate with an accessible way to obtain the
  full value, or scroll appropriately. Test realistic content lengths.

### Preserve orientation and control

- Live updates must preserve the active session, keyboard focus, text input,
  and scroll position where possible. Avoid unexpected reordering while the
  operator is interacting; make deliberate sorting behavior understandable.
- Clearly distinguish selection, keyboard focus, hover, and running status.
- Keep actions and navigation predictable across similar surfaces.
- Reveal occasional detail on demand while keeping frequent tasks readily
  available. Essential actions need a discoverable visible route; double-click,
  right-click, long-press, and shortcuts may provide additional routes.
- Protect consequential actions with an appropriate recovery path or deliberate
  confirmation. Closing a view and terminating a session must be distinguishable.

### Represent the actual system state

- Distinguish loading, empty results, unavailable feeds, stale data, disconnected
  sessions, and failures. Missing data must not imply that work completed or
  that no sessions exist.
- Use consistent, plain-language status labels. Explain unfamiliar terms when
  needed and avoid exposing internal identifiers as the primary explanation.
- Give prompt feedback when an action starts and when it succeeds or fails.
  Error messages should explain the problem and the available next step.
- Retain useful context during partial failures and recovery.

### Make interaction accessible

- Use semantic HTML controls and accessible names. Associate labels and error
  messages with their controls; expose selection and expanded state correctly.
- Support keyboard operation, logical focus order, visible unobscured focus,
  and predictable focus restoration when dialogs close. Avoid keyboard traps;
  account explicitly for terminal input when designing application shortcuts.
- Meet WCAG AA contrast requirements in supported themes: normally 4.5:1 for
  text, 3:1 for qualifying large text, and 3:1 for required control/state visual
  information. Do not assume muted text or status colors pass without checking.
- Meet WCAG 2.2 target-size requirements (24 by 24 CSS pixels or an applicable
  spacing/other exception); favor larger targets for frequent touch actions.
- Support text resizing and reflow of surrounding application controls. Handle
  inherently two-dimensional terminal content without making the rest of the
  application unusable on a narrow viewport.
- Respect reduced-motion preferences. Announce important asynchronous changes
  accessibly without flooding assistive technology with routine terminal output.

### Adapt to desktop and phone tasks

- Preserve access to core tasks at narrow widths through deliberate navigation
  and disclosure. Avoid simply compressing the entire desktop layout.
- Ensure controls do not depend on hover and menus work with touch.
- Keep the active session and its context understandable when panels collapse.

## Implementation and review checklist

For each interface change, identify the affected operator task and check the
relevant items below. Scale verification to the change; record inapplicable
items rather than inventing unnecessary redesign work.
- Can the operator identify what needs attention and the next useful action?
- Does the change reuse established terminology, components, and visual roles?
- Are loading, empty, error, disconnected, and selected states handled where
  applicable, with keyboard focus visible?
- Can the affected flow be completed using a keyboard and using touch where
  supported? Are focus movement and terminal shortcuts predictable?
- Does the rendered interface work at desktop and phone widths, with long
  names, crowded lists, and resized text where relevant?
- Do live updates preserve the operator's place and accurately describe state?
- Have contrast, accessible names, and semantics been checked for changed UI?

Use concrete walkthroughs as appropriate: find a session waiting for input,
switch between two terminals, recover from a disconnected feed, and launch an
agent from a phone. Inspect the rendered result; screenshots help assess layout
but do not establish keyboard behavior or accessible semantics. Use automated
checks where useful alongside manual verification. Report evidence and gaps.

In reviews, describe the trigger, the user-visible problem, and its task impact.
Treat inaccessible essential controls, misleading status, lost focus/input, and
broken core flows as correctness problems. Label optional visual refinements as
suggestions and tie them to a principle rather than preference.

## References

- [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- [Understanding WCAG 2.2](https://www.w3.org/WAI/WCAG22/Understanding/)
- [Nielsen's ten usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)
