import { useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n.js";
import { isMac, shortcutLabel } from "../shortcuts.js";
import { focusedWindow } from "../windows.js";
import { useModal } from "./modal.js";

let shownIn: Window | null = null;
const listeners = new Set<() => void>();

function show(view: Window | null): void {
  shownIn = view;
  for (const listener of listeners) listener();
}

/** The keyboard shortcuts dialog: opened by the timeline's button, the `?` key and Help > Keyboard Shortcuts. */
export const shortcutsDialog = {
  /** Open it in `view`, by default the window with the focus. */
  open: (view: Window = focusedWindow()) => show(view),
  close: () => show(null),
};

/** Every shortcut of the project window, by where it helps; each row is its keys (alternatives) and what they do. */
function sections(): { title: string; rows: [string[], string][] }[] {
  const said = t.shortcuts;
  return [
    {
      title: said.cutting,
      rows: [
        [["S", "Mod+K"], said.split],
        [["B"], said.blade],
        [["[", "]"], said.trim],
        [["Mod+C", "Mod+X", "Mod+V"], said.clipboard],
        [["Mod+D"], said.duplicate],
        [["Delete"], said.remove],
        [["Shift+Delete"], said.ripple],
        [[",", "."], said.nudge],
        [["Mod+Z", isMac ? "Mod+Shift+Z" : "Mod+Y"], said.history],
      ],
    },
    {
      title: said.playback,
      rows: [
        [[said.space], said.play],
        [["J", "K", "L"], said.shuttle],
        [["I", "O"], said.marks],
        [["←", "→"], said.frame],
        [["Shift+←", "Shift+→"], said.second],
        [["Home", "End"], said.ends],
        [["F"], said.fullScreen],
      ],
    },
    {
      title: said.timeline,
      rows: [
        [["+", "-", "0"], said.zoom],
        [["N"], said.snapping],
        [["R"], said.rippleTrim],
        [["M"], said.marker],
        [["Mod+A"], said.selectAll],
        [["Escape"], said.clear],
      ],
    },
    {
      title: said.project,
      rows: [
        [["Mod+L"], said.ask],
        [["Mod+E"], said.exportVideo],
        [["Mod+Shift+T"], said.transcript],
        [["Mod+B", "Mod+J", "Mod+\\"], said.panels],
        [["?"], said.help],
      ],
    },
  ];
}

/** `keys` for display; a lone `+` is the key itself, not a separator. */
const keyText = (keys: string) => (keys === "+" ? keys : shortcutLabel(keys));

/** Draws {@link shortcutsDialog}; mount once, in the project window. */
export function ShortcutsDialogHost() {
  const view = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shownIn,
  );
  if (!view) return null;
  return createPortal(<ShortcutsDialog view={view} />, view.document.body);
}

function ShortcutsDialog({ view }: { view: Window }) {
  const title = useId();
  const box = useRef<HTMLDivElement>(null);
  const onKeyDown = useModal(box, view, shortcutsDialog.close);
  const [groups] = useState(sections);
  return (
    <div className="voiceover-backdrop" onClick={(event) => event.target === event.currentTarget && shortcutsDialog.close()}>
      <div
        ref={box}
        className="voiceover-dialog shortcuts-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        tabIndex={-1}
        data-testid="shortcuts-dialog"
        onKeyDown={onKeyDown}
      >
        <h2 id={title} className="voiceover-title">
          {t.shortcuts.title}
        </h2>
        <div className="shortcuts-groups">
          {groups.map((group) => (
            <section key={group.title}>
              <h3 className="voiceover-heading">{group.title}</h3>
              <dl>
                {group.rows.map(([keys, what]) => (
                  <div key={what} className="shortcuts-row">
                    <dt>
                      {keys.map((key) => (
                        <kbd key={key}>{keyText(key)}</kbd>
                      ))}
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="voiceover-note">{t.shortcuts.rightClick}</p>
        <div className="shortcuts-actions">
          <button className="button" onClick={shortcutsDialog.close}>
            {t.shortcuts.close}
          </button>
        </div>
      </div>
    </div>
  );
}
