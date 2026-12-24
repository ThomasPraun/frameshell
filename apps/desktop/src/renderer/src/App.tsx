import { useCallback, useEffect, useState } from "react";
import type { OpenOutcome, ProjectView } from "../../shared/api.js";
import { AuditionDialogHost } from "./components/AuditionDialog.js";
import { ShortcutsDialogHost } from "./components/ShortcutsDialog.js";
import { ConnectAiHost } from "./components/ConnectAi.js";
import { ContextMenuHost } from "./components/ContextMenu.js";
import { TooltipHost } from "./components/Tooltip.js";
import { UpdateBanner } from "./components/UpdateBanner.js";
import { VoiceoverDialogHost } from "./components/VoiceoverDialog.js";
import { Welcome } from "./components/Welcome.js";
import { Workspace } from "./components/Workspace.js";
import { listenHistoryCommands } from "./history-commands.js";

/** Root: the welcome screen until main attaches a project to this window. */
export function App() {
  const [project, setProject] = useState<ProjectView | null | undefined>(undefined);

  useEffect(() => {
    void window.frameshell.project.current().then(setProject);
  }, []);

  // Edit menu Undo and Redo: text fields on every screen, the timeline when mounted.
  useEffect(() => listenHistoryCommands(), []);

  const onOutcome = useCallback((outcome: OpenOutcome) => {
    if (outcome.status === "opened") setProject(outcome.project);
  }, []);

  if (project === undefined) return <div className="boot" />;
  return (
    <>
      {project ? <Workspace project={project} /> : <Welcome onOutcome={onOutcome} />}
      <UpdateBanner />
      <ContextMenuHost />
      <VoiceoverDialogHost mediaUrl={project?.mediaUrl ?? null} />
      <ConnectAiHost />
      {project && <ShortcutsDialogHost />}
      {project && <AuditionDialogHost mediaUrl={project.mediaUrl} />}
      <TooltipHost />
    </>
  );
}
