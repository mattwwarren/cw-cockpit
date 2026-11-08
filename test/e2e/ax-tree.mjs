// The browser's own accessibility tree (Chromium's, over CDP), for asserting what assistive
// technology is told: roles and parentage after aria-owns is applied, which neither axe's rules nor
// Playwright's role selectors fully reflect.

/**
 * Every node with the given role, with the roles and names of its (non-ignored) children.
 * @param {import("playwright-core").Page} page
 * @param {string} role
 * @returns {Promise<{name: string, children: {role: string, name: string}[]}[]>}
 */
export async function axNodesWithRole(page, role) {
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    /** Children of `node`, looking through ignored nodes (they are not in what a screen reader sees). */
    const visibleChildren = (/** @type {typeof nodes[number]} */ node) =>
      (node.childIds ?? []).flatMap((id) => {
        const child = byId.get(id);
        if (!child) return [];
        return child.ignored ? visibleChildren(child) : [child];
      });
    return nodes
      .filter((node) => !node.ignored && node.role?.value === role)
      .map((node) => ({
        name: String(node.name?.value ?? ""),
        children: visibleChildren(node).map((child) => ({
          role: String(child.role?.value ?? ""),
          name: String(child.name?.value ?? ""),
        })),
      }));
  } finally {
    await session.detach();
  }
}
