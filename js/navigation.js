export function getCurrentSubjectId() {
  const match = location.hash.match(/^#(?:subject|schedule)=(.*)$/);
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return null; }
}

export function updateNavigation(subjectIsOpen, settingsIsOpen = false) {
  const activeRoute = location.hash === "#todo" ? "todo" : settingsIsOpen ? "settings"
    : location.hash === "#grades" ? "grades"
    : location.hash.startsWith("#schedule") ? "schedules" : subjectIsOpen || location.hash === "#subjects" ? "subjects" : "dashboard";
  document.querySelectorAll("[data-route]").forEach((link) => {
    const active = link.dataset.route === activeRoute;
    link.classList.toggle("is-active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

export function navigateTo(hash) {
  location.hash = hash;
}
