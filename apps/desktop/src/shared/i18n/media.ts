// Media view of the sidebar and the source viewer of an editor tab (MediaPanel, SourceViewer).

const en = {
  import: "Import…",
  search: "Search media",
  empty: "No videos, sounds or pictures yet. Import them, or drop them on the window.",
  noneFound: "Nothing with that name.",
  used: "On the timeline",
  chooseMedia: "Choose videos, sounds and pictures",
  mediaFiles: "Media",
  insert: "Insert at playhead",
  insertHint: "Put it where the timeline's playhead is; what comes after moves to make room",
  appendHint: "Put it at the end of its track",
  markIn: "Set start",
  markInHint: "Use the file from here on",
  markOut: "Set end",
  markOutHint: "Use the file up to here",
  marked: (length: string) => `${length} marked`,
  clearMarks: "Clear",
  position: "Position in the file",
  playHint: "Play or pause (Space); J, K, L: back, stop, forward",
  preparing: "Preparing this file…",
  cannotPlay: "This file cannot be played.",
};

const es: typeof en = {
  import: "Importar…",
  search: "Buscar medios",
  empty: "Todavía no hay videos, sonidos ni imágenes. Impórtalos o suéltalos sobre la ventana.",
  noneFound: "No hay nada con ese nombre.",
  used: "En la línea de tiempo",
  chooseMedia: "Elige videos, sonidos e imágenes",
  mediaFiles: "Medios",
  insert: "Insertar en el cursor",
  insertHint: "Lo pone donde está el cursor de reproducción; lo que sigue se corre para hacer lugar",
  appendHint: "Lo pone al final de su pista",
  markIn: "Marcar inicio",
  markInHint: "Usar el archivo desde aquí",
  markOut: "Marcar fin",
  markOutHint: "Usar el archivo hasta aquí",
  marked: (length) => `${length} marcados`,
  clearMarks: "Quitar marcas",
  position: "Posición en el archivo",
  playHint: "Reproducir o pausar (Espacio); J, K, L: atrás, detener, adelante",
  preparing: "Preparando este archivo…",
  cannotPlay: "Este archivo no se puede reproducir.",
};

/** English and Spanish strings of the Media view and the source viewer. */
export const media = { en, es };
