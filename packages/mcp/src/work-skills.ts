import { type SkillCatalog, SkillsExtension, memorySkillFiles } from "@modelcontextprotocol/server/ext/skills";

/** Folder of the core skill; its URI is `skill://frameshell/SKILL.md`. */
const CORE = "frameshell";
const CORE_URI = `skill://${CORE}/SKILL.md`;

/** A kind of work served as its own skill, so a client can pick it by its description alone. */
interface WorkSkill {
  /** Skill name and folder. Claude Code shows it as `frameshell:<name>`. */
  name: string;
  /** When to use it: the only text a client reads before loading the skill. */
  description: string;
  /** File of the core skill that says how, relative to its folder. */
  source: string;
}

/** The kinds of work people ask for by name. Each one is a reference file of the core skill: the text lives there only. */
export const WORK_SKILLS: readonly WorkSkill[] = [
  {
    name: "edit-by-transcript",
    description: "Cut footage of someone talking by its words in Frameshell: remove silences, filler words and retakes, add subtitles, export and check that no word was lost. Use for a talk, a class, a vlog or any recording with speech.",
    source: "reference/transcript-editing.md",
  },
  {
    name: "make-reel",
    description: "Turn a take of a person talking to camera into a vertical reel, short or TikTok in Frameshell: tight cuts, captions with a keyword, zooms, graphics, sound, cover and platform safe zones.",
    source: "reference/reels.md",
  },
  {
    name: "motion-film",
    description: "Make a film from a brief with no footage in Frameshell: product launch, promo, explainer or animated ad. Storylines, style, storyboard on a beat grid, animatic, generated clips, sound and finals.",
    source: "reference/motion-films.md",
  },
  {
    name: "multicam",
    description: "Edit a conversation with several people in Frameshell: podcast, interview, panel or a Zoom, Meet or Teams recording. Sync cameras and mics, switch to whoever speaks, review and correct the shots.",
    source: "reference/multicam.md",
  },
  {
    name: "voiceover",
    description: "Generate a narration from text in Frameshell with a speech provider, place it phrase by phrase on the timeline and caption it. Use when a video needs a voice nobody recorded.",
    source: "reference/voiceover.md",
  },
  {
    name: "video-from-audio",
    description: "Make a video from an audio recording in Frameshell: podcast episode, talk or voice note with no picture. Scene plan from the transcript, then one clip per scene.",
    source: "reference/video-from-audio.md",
  },
  {
    name: "match-reference",
    description: "\"Make it like this video\": measure a reference video in Frameshell (cuts, colours, look, rhythm, text, loudness, tempo) and compare our film with it.",
    source: "reference/reference-video.md",
  },
  {
    name: "review-film",
    description: "Check a reel or film made in Frameshell before showing it to the person: contact, phone and motion sheets of the export, a scoring rubric, scoped fixes and when to stop.",
    source: "reference/critique.md",
  },
  {
    name: "shoot-script",
    description: "Write a script to record on camera in Frameshell from the person's own script or idea, compare the recorded takes with it, choose takes and assemble the first cut.",
    source: "reference/shoot-scripts.md",
  },
  {
    name: "fit-music",
    description: "Fit music to a cut in Frameshell: land the last hit on a frame, compare candidate tracks at one loudness, move cuts onto the beat, duck the music under the voice.",
    source: "reference/music.md",
  },
];

/**
 * The skills of the MCP skills extension: the core skill as it is, plus one per entry of {@link WORK_SKILLS} built from
 * the core skill's own reference file. `files` maps a path in the core skill's folder to its Markdown.
 */
export function workSkillFiles(files: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  if (files["SKILL.md"] === undefined) return out;
  for (const [path, text] of Object.entries(files)) out[`${CORE}/${path}`] = text;
  for (const { name, description, source } of WORK_SKILLS) {
    const text = files[source];
    if (text === undefined) continue;
    out[`${name}/SKILL.md`] = [
      "---",
      `name: ${name}`,
      // A JSON string is a valid YAML scalar, whatever punctuation the description holds.
      `description: ${JSON.stringify(description)}`,
      "---",
      "",
      `> Read \`${CORE_URI}\` first when you have not: ground rules, work loop, review mode. Every \`frameshell <command>\` below is also an MCP tool: \`frameshell clip add\` is \`clip_add\`, \`--snap-to\` is \`snapTo\`. Use the tools.`,
      "",
      absoluteLinks(text, source),
    ].join("\n");
  }
  return out;
}

/** Catalog of {@link workSkillFiles}, or null without a core skill. Throws when a skill breaks the extension's rules. */
export async function loadWorkSkills(files: Readonly<Record<string, string>>): Promise<SkillCatalog | null> {
  const skills = workSkillFiles(files);
  if (Object.keys(skills).length === 0) return null;
  // The files are part of the build: they cannot change while the server runs.
  return SkillsExtension.load(memorySkillFiles(skills), { strict: true, cacheHint: { ttlMs: 3_600_000, cacheScope: "private" } });
}

/** Relative Markdown links of `text` (the core skill's file `source`) as URIs of the core skill, since the text moved to another folder. */
function absoluteLinks(text: string, source: string): string {
  const folder = source.split("/").slice(0, -1);
  return text.replace(/\]\((?![a-z][a-z0-9+.-]*:|#)([^)\s]+)\)/g, (_link, target: string) => {
    const [path, anchor] = target.split("#") as [string, string?];
    const parts = [...folder];
    for (const part of path.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    return `](skill://${CORE}/${parts.join("/")}${anchor === undefined ? "" : `#${anchor}`})`;
  });
}
