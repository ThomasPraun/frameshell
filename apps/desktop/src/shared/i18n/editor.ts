// Editor tabs, script scene hovers, file explorer (EditorArea, Explorer).

const en = {
  openFiles: "Open files",
  closeTab: (name: string) => `Close ${name}`,
  closeTabUnsaved: (path: string) => `Close ${path} (unsaved)`,
  showTranscript: (shortcut: string) => `Show the transcript of the timeline's media (${shortcut})`,
  noEditor: "This file type has no editor. Place it on the timeline to play it in the preview; a sound can also be heard with Listen… in its menu.",
  /** Label of a finished export played in its tab (#825). */
  exportVideo: (path: string) => `Export ${path}`,
  exportImage: (path: string) => `Image ${path}`,
  discard: (path: string) => `Discard unsaved changes to ${path}?`,
  diskChanged: "This file changed on disk while you were editing.",
  diskDeleted: "This file was deleted on disk. Saving recreates it.",
  loadDisk: "Load disk version",
  notSaved: (reason: string) => `Not saved: ${reason}`,
  emptyOpen: (shortcut: string) => `Open a script or JSON file from the explorer, or the transcript (${shortcut}).`,
  emptyOpenFile: "Open a script or JSON file from the explorer.",
  emptyHint: "Saved files go through frameshelld, so the agent sees your edits right away.",
  wholeScriptLinked: (count: number, clips: string) =>
    `${count} ${count === 1 ? "clip" : "clips"} linked to the whole script (${clips}). Click to select ${count === 1 ? "it" : "them"}.`,
  sceneLinked: (slug: string, count: number, clips: string) =>
    `Scene \`#${slug}\`: ${count} ${count === 1 ? "clip" : "clips"} (${clips}). Click the heading to select ${count === 1 ? "it" : "them"}.`,
  sceneUnlinked: (slug: string) =>
    `Scene \`#${slug}\` has no clips yet. Link one with \`frameshell clip set <clip> --script-ref <script>#${slug}\`.`,
  folderEmpty: "This folder is empty.",
  projectFiles: "Project files",
  open: "Open",
  addToTimeline: "Add to timeline",
  close: "Close",
  closeOthers: "Close others",
  closeAll: "Close all",
  reveal: (platform: "mac" | "windows" | "linux"): string =>
    platform === "mac" ? "Reveal in Finder" : platform === "windows" ? "Show in File Explorer" : "Show in file manager",
  copyPath: "Copy path",
  moveToTrash: (windows: boolean): string => (windows ? "Move to Recycle Bin" : "Move to Trash"),
  generateVoiceover: "Generate voiceover…",
  placeVoiceover: "Place voiceover…",
};

const es: typeof en = {
  openFiles: "Archivos abiertos",
  closeTab: (name) => `Cerrar ${name}`,
  closeTabUnsaved: (path) => `Cerrar ${path} (sin guardar)`,
  showTranscript: (shortcut) => `Mostrar la transcripción de los medios de la línea de tiempo (${shortcut})`,
  noEditor: "Este tipo de archivo no tiene editor. Colócalo en la línea de tiempo para reproducirlo en la vista previa; un sonido también se puede oír con Escuchar… en su menú.",
  exportVideo: (path) => `Exportación ${path}`,
  exportImage: (path) => `Imagen ${path}`,
  discard: (path) => `¿Descartar los cambios sin guardar de ${path}?`,
  diskChanged: "Este archivo cambió en el disco mientras lo editabas.",
  diskDeleted: "Este archivo se eliminó del disco. Al guardar se vuelve a crear.",
  loadDisk: "Cargar la versión del disco",
  notSaved: (reason) => `No se guardó: ${reason}`,
  emptyOpen: (shortcut) => `Abre un guion o un archivo JSON desde Archivos, o la transcripción (${shortcut}).`,
  emptyOpenFile: "Abre un guion o un archivo JSON desde Archivos.",
  emptyHint: "Los archivos guardados pasan por frameshelld, así que el agente ve tus cambios al instante.",
  wholeScriptLinked: (count, clips) =>
    `${count === 1 ? "1 clip vinculado" : `${count} clips vinculados`} a todo el guion (${clips}). Haz clic para seleccionar${count === 1 ? "lo" : "los"}.`,
  sceneLinked: (slug, count, clips) =>
    `Escena \`#${slug}\`: ${count} ${count === 1 ? "clip" : "clips"} (${clips}). Haz clic en el encabezado para seleccionar${count === 1 ? "lo" : "los"}.`,
  sceneUnlinked: (slug) =>
    `La escena \`#${slug}\` aún no tiene clips. Vincula uno con \`frameshell clip set <clip> --script-ref <script>#${slug}\`.`,
  folderEmpty: "Esta carpeta está vacía.",
  projectFiles: "Archivos del proyecto",
  open: "Abrir",
  addToTimeline: "Agregar a la línea de tiempo",
  close: "Cerrar",
  closeOthers: "Cerrar las demás",
  closeAll: "Cerrar todas",
  reveal: (platform) =>
    platform === "mac" ? "Mostrar en Finder" : platform === "windows" ? "Mostrar en el Explorador de archivos" : "Mostrar en el gestor de archivos",
  copyPath: "Copiar ruta",
  moveToTrash: (windows) => (windows ? "Mover a la Papelera de reciclaje" : "Mover a la Papelera"),
  generateVoiceover: "Generar voz en off…",
  placeVoiceover: "Colocar voz en off…",
};

/** English and Spanish strings of editor tabs, script hovers and the file explorer. */
export const editor = { en, es };
