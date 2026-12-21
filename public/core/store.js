// Every localStorage key the page uses, in one place.
export const KEYS = {
  layout: "cockpit.layout.v1",
  theme: "cockpit.theme",
  tabGroupsCollapsed: "cockpit.tabgroups.collapsed",
  treeCollapsed: "cockpit.tree.collapsed",
  servers: "cockpit.servers",
  serversActive: "cockpit.servers.active",
  serversOpen: "cockpit.servers.open",
};

// localStorage that never throws (private mode, blocked storage).
export const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};
