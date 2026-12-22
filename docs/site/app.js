const one = (selector) => document.querySelector(selector);
const root = document.documentElement;
const menu = one(".mobile");
const nav = one("#nav");

function setNavigation(open) {
  menu.setAttribute("aria-expanded", String(open));
  menu.setAttribute(
    "aria-label",
    open ? "Close navigation" : "Open navigation",
  );
  nav.classList.toggle("open", open);
}
menu.onclick = () => {
  const opening = !nav.classList.contains("open");
  setNavigation(opening);
  if (opening) nav.querySelector("a")?.focus();
};
document.addEventListener("focusin", (event) => {
  if (
    nav.classList.contains("open") &&
    !nav.contains(event.target) &&
    !menu.contains(event.target)
  )
    setNavigation(false);
});
document.addEventListener("click", (event) => {
  if (!menu.contains(event.target) && !nav.contains(event.target))
    setNavigation(false);
});

const active = one(".rail [aria-current]");
if (active?.offsetTop > nav.clientHeight - 70)
  nav.scrollTop = active.offsetTop - 120;

one(".mode").onclick = () => {
  const theme = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = theme;
  try {
    localStorage.setItem("kw-docs-theme", theme);
  } catch {}
};

for (const container of document.querySelectorAll("[data-tabs]")) {
  const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
  const activate = (nextTab, moveFocus = false) => {
    for (const tab of tabs) {
      const selected = tab === nextTab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      if (panel) panel.hidden = !selected;
    }
    if (moveFocus) nextTab.focus();
  };
  tabs.forEach((tab, index) => {
    tab.onclick = () => activate(tab);
    tab.onkeydown = (event) => {
      if (event.key === "ArrowRight") {
        event.preventDefault();
        activate(tabs[(index + 1) % tabs.length], true);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        activate(tabs[(index - 1 + tabs.length) % tabs.length], true);
      } else if (event.key === "Home") {
        event.preventDefault();
        activate(tabs[0], true);
      } else if (event.key === "End") {
        event.preventDefault();
        activate(tabs[tabs.length - 1], true);
      }
    };
  });
}

for (const button of document.querySelectorAll("button.copy")) {
  button.onclick = async () => {
    const code = button.closest(".example").querySelector("code");
    const label = button.querySelector("span");
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      label.textContent = "Text selected";
    }
    setTimeout(() => {
      label.textContent = "Copy";
    }, 1800);
  };
}

const links = Array.from(document.querySelectorAll("aside a"));
const sections = links.map((a) => document.getElementById(a.hash.slice(1)));
function markHeading() {
  let current = 0;
  sections.forEach((node, i) => {
    if (node?.getBoundingClientRect().top <= 122) current = i;
  });
  links.forEach((link, i) => {
    if (i === current) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}
if (links.length) {
  markHeading();
  window.addEventListener("scroll", markHeading, { passive: true });
}

const dialog = one("dialog");
const input = one("dialog input");
const list = one(".results");
list.id = "matches";
list.setAttribute("role", "listbox");
list.setAttribute("aria-label", "Matching sections");
input.setAttribute("role", "combobox");
input.setAttribute("aria-expanded", "true");
input.setAttribute("aria-controls", list.id);

let position = 0;
function select(index) {
  const items = list.querySelectorAll("a");
  if (!items.length) return;
  position = (items.length + index) % items.length;
  items.forEach((a, i) =>
    a.setAttribute("aria-selected", String(i === position)),
  );
  const selected = items[position];
  input.setAttribute("aria-activedescendant", selected.id);
  selected.scrollIntoView({ block: "nearest" });
}

function showResults() {
  const query = input.value.trim().toLowerCase();
  const words = query.split(/\s+/);
  const hits = [];
  for (const item of window.kithwireDocs) {
    const label = (item.title + " " + item.part).toLowerCase();
    if (!query && item.part) continue;
    const text = label + " " + item.body.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const score =
      Number(item.title.toLowerCase() === query) * 10 +
      Number(label.includes(query)) * 5 +
      words.filter((w) => label.includes(w)).length +
      Number(!item.part);
    hits.push({ item, score });
  }
  list.replaceChildren();
  input.removeAttribute("aria-activedescendant");
  if (!hits.length) {
    const p = document.createElement("p");
    p.textContent = "No results. Try a platform or an API name.";
    list.append(p);
    return;
  }
  hits
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .forEach(({ item }, i) => {
      const a = document.createElement("a");
      a.setAttribute("role", "option");
      a.id = "match-" + i;
      a.href = item.href;
      a.textContent = item.part || item.title;
      if (item.part) {
        const small = document.createElement("small");
        small.textContent = item.title;
        a.prepend(small);
      }
      a.onclick = () => dialog.close();
      list.append(a);
    });
  select(0);
}

function openSearch() {
  setNavigation(false);
  dialog.showModal();
  input.value = "";
  showResults();
  input.focus();
}
one("button.search").onclick = openSearch;
one("dialog button").onclick = () => dialog.close();
input.oninput = showResults;
input.onkeydown = (event) => {
  if (event.key === "Enter") {
    list.querySelectorAll("a")[position]?.click();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    select(position + (event.key === "ArrowUp" ? -1 : 1));
  }
};
if (!navigator.platform.includes("Mac")) one("kbd").textContent = "Ctrl K";
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!dialog.open) openSearch();
  } else if (event.key === "Escape" && nav.classList.contains("open")) {
    setNavigation(false);
    menu.focus();
  }
});
