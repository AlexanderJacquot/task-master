// The switches of `ideas.html`: each idea on or off over the same page, and links to where it
// shows. `?ideas=tags,roadmap` (or `none`) and `?theme=dark` choose how it opens; both are
// then kept for the tab and leave the address, since the hash router would take them for the
// route's own search.
import { useState } from "react";
import { cx, FOCUS } from "../components/ui";
import { IDEAS, type Idea, parseIdeas, setIdeas, useIdeas } from "../ideas/flags";
import { applyTheme } from "../lib/theme";

const TEXT: Record<Idea, { name: string; what: string; where: Array<[string, string]> }> = {
  tags: {
    name: "Tag strip",
    what: "One click filters by a tag. Ctrl/⌘+click adds another.",
    where: [
      ["Project", "#/project/p-site"],
      ["All tasks", "#/all"],
    ],
  },
  roadmap: {
    name: "Richer roadmap",
    what: "Today band, events, labels beside short bars, flags on close dates.",
    where: [
      ["Roadmap", "#/roadmap"],
      ["One epic", "#/roadmap?epic=e-shop"],
    ],
  },
  overview: {
    name: "Overview panel",
    what: "Capacity, free times, the week and what comes next.",
    where: [["Today", "#/today"]],
  },
  phases: {
    name: "Phases",
    what: "Epics as dated columns (Phases tab), and dates on epic swimlanes.",
    where: [["Project", "#/project/p-site"]],
  },
  milestones: {
    name: "Milestones",
    what: "A diamond on tasks tagged #milestone, everywhere they show.",
    where: [
      ["Roadmap", "#/roadmap"],
      ["Project", "#/project/p-site"],
    ],
  },
};

const ON_KEY = "ideas-demo.on";
const THEME_KEY = "ideas-demo.theme";

export function startIdeas(params: URLSearchParams) {
  for (const [name, key] of [
    ["ideas", ON_KEY],
    ["theme", THEME_KEY],
  ] as const) {
    const value = params.get(name);
    if (value !== null) sessionStorage.setItem(key, value);
  }
  setIdeas(parseIdeas(sessionStorage.getItem(ON_KEY) ?? ""));
  showTheme(sessionStorage.getItem(THEME_KEY) === "dark");
  if (location.search) history.replaceState(null, "", location.pathname + location.hash);
}

function showTheme(dark: boolean) {
  sessionStorage.setItem(THEME_KEY, dark ? "dark" : "light");
  applyTheme(dark ? "dark" : "light", document.documentElement, false);
}

export function IdeasSwitcher() {
  const on = useIdeas();
  const [open, setOpen] = useState(true);
  const change = (next: Idea[]) => {
    setIdeas(next);
    sessionStorage.setItem(ON_KEY, next.length ? next.join(",") : "none");
  };
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const theme = (next: boolean) => {
    showTheme(next);
    setDark(next);
  };
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cx(
          "fixed bottom-2 left-2 z-50 rounded-lg border border-line-strong bg-overlay px-3 py-1.5 text-[13px] shadow-lg",
          FOCUS,
        )}
      >
        Ideas · {on.size}/{IDEAS.length}
      </button>
    );
  return (
    <section
      aria-label="Ideas being tried"
      className="fixed bottom-2 left-2 z-50 w-[218px] rounded-xl border border-line-strong bg-overlay p-3 text-[13px] shadow-xl"
    >
      <div className="mb-2 flex items-center gap-3">
        <h2 className="flex-1 font-medium text-ink">Ideas</h2>
        <button
          type="button"
          className="text-ink-3 hover:text-ink"
          onClick={() => change(on.size ? [] : [...IDEAS])}
        >
          {on.size ? "All off" : "All on"}
        </button>
        <button type="button" className="text-ink-3 hover:text-ink" onClick={() => theme(!dark)}>
          {dark ? "Light" : "Dark"}
        </button>
        <button type="button" className="text-ink-3 hover:text-ink" onClick={() => setOpen(false)}>
          Hide
        </button>
      </div>
      <ul className="flex flex-col gap-2">
        {IDEAS.map((idea) => (
          <li key={idea} title={TEXT[idea].what}>
            <label className="flex cursor-pointer items-center gap-2 text-ink">
              <input
                type="checkbox"
                className="accent-accent"
                checked={on.has(idea)}
                onChange={(e) =>
                  change(IDEAS.filter((i) => (i === idea ? e.target.checked : on.has(i))))
                }
              />
              <span className="flex-1">{TEXT[idea].name}</span>
            </label>
            <p className="flex gap-2.5 pl-5.5">
              {TEXT[idea].where.map(([label, href]) => (
                <a key={href} href={href} className="text-[12px] text-accent hover:underline">
                  {label}
                </a>
              ))}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-2 border-t border-line pt-2 text-[12px] text-ink-3">
        Sample data, clock set to 10:20. Nothing is saved.
      </p>
    </section>
  );
}
