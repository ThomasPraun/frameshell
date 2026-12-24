// Every visible string of the landing. es.ts must match this shape (it is typed as Dict).
// Strings used with set:html carry trusted inline markup (<br />, <code>, <span>).

export const en = {
  meta: {
    title: "Frameshell: an IDE for video",
    description:
      "Edit any video by asking for it: an AI agent cuts pauses, adds subtitles and logos, cuts between cameras in podcasts, interviews and recorded calls, turns an audio file into a video and one recording into shorts, and makes thumbnails and posters, while you watch and fix it in the timeline. Open source desktop app for macOS, Windows and Linux.",
    ogLocale: "en_US",
  },
  header: {
    home: "Frameshell home",
    nav: "Main",
    features: "Features",
    start: "Get started",
    docs: "Docs",
    download: "Download",
    agents: "Agents",
    switchLabel: "ES",
    switchAria: "Ver en español",
  },
  hero: {
    marker: "Intro",
    lines: ["An IDE", "for video."],
    lede: "Edit any video by asking for it. An AI agent cuts the pauses, adds subtitles and your logo, cuts between cameras in podcasts, interviews and recorded calls, and turns a recording into vertical shorts or an audio file into a video. Thumbnails and posters work the same way. You watch every change in the preview and the timeline, and fix anything by hand.",
    download: "Download",
    source: "View source on GitHub",
    platforms: "for macOS, Windows and Linux. Free and open source,",
    otherDownloads: "Other downloads",
  },
  showcase: {
    label: "One chat, one video that keeps improving",
    start: "Start the edit",
    chat: "Chat with the agent",
    placeholder: "Ask for the next change",
    fileNote: "9 seconds, straight from the camera",
    watch: "Watch this version",
    play: "Play",
    pause: "Pause",
    mute: "Mute",
    soundOn: "Turn sound on",
    showOriginal: "See the original",
    showEdited: "Back to the edit",
    thumb: "Thumbnail, 1920 × 1080",
    thumbAlt: "Thumbnail: the host and the guest with the word MESS behind them",
    foot: "Every version is a real export from Frameshell. The footage was generated with AI for this demo.",
    seeProject: "See the project folder",
    explorer: "Explorer",
    lanes: {
      subtitles: "Subtitles",
      graphics: "Graphics",
      behind: "Behind",
      video: "Video",
      music: "Music",
      sfx: "Effects",
    },
    steps: [
      {
        ask: "Cut the dead air after her question, clean up the voices and add subtitles.",
        reply: "I cut 1.7 seconds: the silence and his “um”, with no word clipped. The voices have less noise and a steadier level, and the subtitles come from the transcript.",
      },
      {
        ask: "It's one fixed shot. Cut to whoever is talking.",
        reply: "Four shots now: her question, his answer, both of them, and her again. They are framed from your single take, each with a slow push in.",
      },
      {
        ask: "Add the show's title and his name. Draw what he says about timelines, and put the word MESS on the wall behind them.",
        reply: "The title is on the wall beside her while she asks, so the video never stops. The tidy timeline falls apart when he says “mess”, and the big word lands behind them. All of it is code you can change.",
      },
      {
        ask: "Make it look like film.",
        reply: "I warmed the colour, added contrast, a vignette and light grain, and framed it with wide bars.",
      },
      {
        ask: "Now add music that stays under the voices, and a couple of quiet sound effects.",
        reply: "The music comes in softly under her question and climbs slowly, always below the voices. I added two effects. Frameshell made all the sound on your computer, so there is no licence to clear.",
      },
      {
        ask: "End on our sponsor, right after she mentions them.",
        reply: "The corners of the frame close in and become their logo, on the last hit of the music. The episode is finished.",
      },
      {
        ask: "Give me a vertical short of his answer and a thumbnail.",
        reply: "Both come from the same edit. The short is framed on him at 1080 × 1920 with larger subtitles.",
      },
      {
        ask: "Where is all of this now?",
        reply: "In one folder on your computer: your recording untouched, one timeline per video, and every export. The episode and the short are two edits of the same recording, so nothing is copied or lost.",
      },
    ],
    project: {
      marker: "Project",
      title: "One recording becomes a whole project.",
      lede: "Everything lives as plain files in one folder: your video, its transcript, one timeline per video, and the animations as code. The short comes from the same recording, so nothing is copied or lost.",
      files: [
        { path: "assets/podcast.mp4", by: "you", note: "Your recording. It is the only file you bring." },
        { path: "transcripts/podcast.words.json", by: "automatic", note: "Every spoken word with its time. Subtitles and clean cuts start here." },
        { path: "timelines/main.json", by: "agent and you", note: "The episode. Dragging a clip in the app changes this file, and so does the agent." },
        { path: "timelines/short.json", by: "agent", note: "The short: a second edit of the same recording, on the same scale as the episode. Changing one never touches the other." },
        { path: "compositions/hyperframes/title/index.html", by: "agent", note: "The title, written as a web page and rendered over the video." },
        { path: "exports/episode.mp4", by: "export", note: "The finished episode, with subtitles and levelled sound." },
        { path: "exports/short-9x16.mp4", by: "export", note: "The vertical short. Export it again whenever the episode changes." },
      ],
    },
  },
  loop: {
    marker: "Loop",
    title: "You and the agent<br />share one timeline.",
    agent: "Agent",
    you: "You",
    steps: [
      {
        you: false,
        title: "Ask for the edit",
        body: "Describe what you want in your own words, in the AI app you already use: Claude Desktop, the ChatGPT desktop app, or a coding agent like Claude Code, Codex or Gemini CLI. It makes the change in your project.",
      },
      {
        you: true,
        title: "Watch it build",
        body: "The preview and the timeline update as each change lands. Titles and animations render in the background.",
      },
      {
        you: true,
        title: "Fix it by hand",
        body: "Trim, move or split clips, or click a word in the transcript to restore it. Your edits and the agent's live in the same project.",
      },
      {
        you: false,
        title: "Pick up from there",
        body: "The agent works from the timeline as it is now. Each of its changes can be reviewed and undone.",
      },
    ],
  },
  features: {
    marker: "Features",
    title: "Everything an edit needs, readable by an agent.",
    transcript: {
      title: "Edit by transcript",
      body: "A word-level transcript synced with the timeline. The agent cuts filler words and repeated takes; click a struck word to bring its audio back.",
      // [word, seconds, cut by the agent]
      words: [
        ["So", 0.3, true],
        ["um,", 0.5, true],
        ["today", 0.4, false],
        ["we", 0.2, false],
        ["talk", 0.4, false],
        ["the", 0.2, true],
        ["the", 0.3, false],
        ["best", 0.3, false],
        ["timelines.", 0.6, false],
        ["You", 0.3, true],
        ["know,", 0.4, true],
        ["for", 0.3, false],
        ["video.", 0.7, false],
      ] as [string, number, boolean][],
    },
    review: {
      title: "Review what the agent did",
      body: "Agent changes are grouped into steps, labelled with the agent that made them. Undo any of them.",
      you: "you",
      steps: ["Cut 1.8 s of silence", "Move the logo", "Add 13 subtitles"],
      revert: "Revert",
    },
    layers: {
      title: "Layers without limits",
      body: "Footage, music, voice-over, logos, subtitles, titles and animations, each on its own track.",
      items: ["Video", "Audio", "Subtitles", "Logos", "Titles"],
    },
    engines: {
      title: "Any video engine",
      body: "Clips come from your footage, HTML animations, React components, including your own app's code, or a plugin.",
      items: ["Footage", "HyperFrames", "Remotion", "Your plugin"],
    },
    export: {
      title: "Export for every platform",
      body: "YouTube 1080p and 1440p, or vertical for Shorts, Reels and TikTok. Subtitles burn in and loudness is evened out.",
    },
    json: {
      title: "A project is a JSON file",
      body: "For developers: the timeline has a published schema. You, the agent and the CLI all edit the same file, and git diffs it.",
    },
    mcp: {
      title: "MCP server",
      body: "Drive a project from Claude Desktop, the ChatGPT desktop app, Claude Code or any MCP client, frames included.",
    },
    multicam: {
      title: "Multicam, cut by key",
      body: "One file per camera or per person, synced by their sound into one group. While it plays, press 1 to 9 to cut to that angle, or click it in the Angles view. Shift adds it to the shot.",
      angles: ["Wide", "Host", "Guest"],
      hint: "Click an angle, or focus one and press 1, 2 or 3.",
      program: "Program",
    },
    director: {
      title: "The agent directs",
      body: "frameshell direct picks every shot by who speaks: both people on a quick exchange, wide on silence and laughter. The same recording gives the same shots, and the ones you chose by hand stay.",
      // [group second, shot, reason, confidence]
      shots: [
        ["0:00", "Host", "speaks", 0.92],
        ["0:06", "Host + Guest", "quick exchange", 0.81],
        ["0:09", "Wide", "laughter", 0.74],
        ["0:11", "Guest", "short turn", 0.38],
      ] as [string, string, string, number][],
      review: "review",
    },
    gallery: {
      title: "Angles from a recorded call",
      body: "A Zoom, Meet or Teams recording in gallery view becomes one angle per person. A shared screen shows whole, or as picture-in-picture with whoever speaks.",
      people: ["Ana", "Ben", "Caro", "Dev"],
      angles: "4 angles",
    },
    language: {
      title: "In English and Spanish",
      body: "The app follows your system language. Switch it in View > Language, no restart needed.",
      // Language names and the welcome button in each, as the app shows them.
      samples: [
        ["English", "New from video, audio or image…"],
        ["Español", "Nuevo desde un video, audio o imagen…"],
      ] as [string, string][],
    },
  },
  finish: {
    marker: "Finish",
    title: "From the rough cut<br />to the finished film.",
    lede: "Colour, music, titles, voice and every size you need. Ask for each one, watch it happen, and change it by hand.",
    guide: "Read the guide",
    colour: {
      title: "Colour that fits the film",
      body: "The agent measures each clip, corrects exposure and white balance, and gives it a look. Six are built in, and your own LUTs work too. Grain, vignette and cinema bars finish it.",
      original: "Original",
      hint: "Pick a look.",
    },
    shoot: {
      title: "Record with a teleprompter",
      body: "Camera, microphone and screen at once. The script follows your voice, and every take is compared with it.",
      script: "Three coffee shops, one street, and only ten minutes to try them.",
      // Word of the script that the first take skips, counted from 0.
      skipped: 6,
      take: "Take {n}",
      missed: "Skipped: “{word}”",
      match: "Matches the script",
    },
    variants: {
      title: "One edit, every size",
      body: "Horizontal, square, portrait and vertical from the same cuts. Versions per language or product come from a table.",
      headline: "Three coffee shops",
    },
    music: {
      title: "Music that knows where the cut is",
      body: "Cuts move onto the beat, the track dips while someone speaks, and its last hit lands on the end card. No track? Make one on your computer.",
      tracks: ["Video", "Voice", "Music"],
      endCard: "End card",
      steps: ["Cuts on the beat", "Lower under the voice", "Last hit on the end card"],
    },
    titles: {
      title: "Titles, transitions and motion",
      body: "Name tags, cards and charts in HTML or React, 3D scenes from Blender, wipes, pushes and slow zooms. Each one is a clip you can move.",
      people: [
        ["Laura", "Host"],
        ["Marcos", "Film editor"],
      ] as [string, string][],
    },
    brand: {
      title: "Your brand, captured",
      body: "Logo, colours and fonts read from your website. They become rules that every video follows.",
      items: ["Logo", "Colours", "Font"],
    },
    voice: {
      title: "Voiceover from a script",
      body: "OpenAI voices, paid on your own account. Numbers are spelled out for the voice and stay as digits in the captions.",
      labels: ["Script", "Voice", "Captions"],
      written: "Save 20% today",
      spoken: "Save twenty percent today",
    },
    reference: {
      title: "Make it like this video",
      body: "Give it a video you like. Frameshell measures its rhythm, colour and sound, so yours can follow them without copying its content.",
      labels: ["Reference", "Yours"],
      unit: "Shot lengths",
    },
    handoff: {
      title: "Ready to publish, or to hand off",
      body: "Export for each platform, or send the whole timeline to another editor.",
    },
  },
  workflows: {
    marker: "Workflows",
    title: "Five ways to start.",
    recording: {
      title: "From a recording",
      body: "Vlogs, interviews, podcasts, classes. The agent removes silences and repeated takes, trims the intro, adds subtitles, evens out loudness and cuts shorts for social media. You review the result and restore anything it shouldn't have cut.",
      ops: ["Silences", "Retakes", "Subtitles", "Loudness", "Shorts"],
    },
    script: {
      title: "From a script",
      body: "Explainers, product demos, shorts. Write the script, drop in your clips and a voice-over, and let the agent build the titles and animations.",
      hook: "## Hook",
      hookLine: "Three cafés, one street.",
      clip: "![](clips/street.mov)",
      spot: "## The secret spot",
      spotLine: "Show the sign, then my reaction.",
    },
    audio: {
      title: "From audio",
      body: "Podcasts, talks, voice notes. Open the audio file and Frameshell puts it over a background with the title and subtitles. Want more? The agent plans scenes from the transcript, you correct the plan, and it builds them with Remotion or HyperFrames.",
      lanes: ["Subtitles", "Background with the title", "Your audio"],
    },
    conversation: {
      title: "From a conversation",
      body: "Podcasts, interviews, panels, recorded calls: one camera per person or a call recorded in gallery view. The agent cuts to whoever speaks and holds both people when they answer each other. You change any shot with the number keys.",
      // [shot, keys]
      shots: [
        ["Ana", "1"],
        ["Ana + Ben", "1 2"],
        ["Ben", "2"],
        ["Wide", "3"],
        ["Ana", "1"],
      ] as [string, string][],
    },
    picture: {
      title: "From a frame or a picture",
      body: "Thumbnails, posters, social cards. Press Cmd+Shift+S on any frame of your video, or drop in your pictures: each one becomes a layer. The agent adds the title and the logo, you point at anything to change it, and export PNG, JPEG or WebP.",
      // Topmost first, as the app's Layers panel lists them.
      layers: ["Title", "Logo", "frame-00-04"],
      layersLabel: "Layers",
      shortcut: "Cmd Shift S",
      export: "Export image",
      size: "1280 × 720",
      // On the picture itself; the clip is in English, so it stays English on both pages.
      headline: "What can't you edit without?",
      alt: "A YouTube thumbnail made from a frame of the podcast, with its layers",
    },
  },
  start: {
    marker: "Get started",
    title: "Start in a minute.",
    download: {
      title: "Download the app",
      appleSilicon: "Apple silicon",
      intel: "Intel",
      windowsInstaller: "x64 installer",
      macNote: "Signed and notarized.",
      windowsNote: 'Unsigned for now: SmartScreen asks once ("More info", then "Run anyway").',
      linuxNote: "x64. Beta: tested in CI, not yet by hand.",
      allBefore: "All files and checksums are on the",
      releasePage: "release page",
      allAfter: ".",
    },
    folder: {
      title: "Start a project",
      body: "On the welcome screen choose <strong>New from video, audio or image…</strong> (or drop your files there), or <strong>Open folder…</strong> for a folder you already have.",
      aside: "If you tick <strong>Transcribe what is said</strong> and the transcription tool is not on your computer yet, Frameshell tells you the size and asks first; you can skip it. Other tools it needs (ffmpeg, headless Chrome) download when first used.",
    },
    connect: {
      title: "Connect your AI",
      body: "Install Claude Desktop or the ChatGPT desktop app and open it once. Then in Frameshell click <strong>Connect your AI</strong> in the project window's title bar, and <strong>Connect</strong> on that app's card. Quit and reopen the app once to finish.",
      aside: "This needs Frameshell 0.19 or later. With 0.18, open a project and click <strong>Connect Claude Desktop</strong> above the terminal instead (the ChatGPT desktop app needs 0.19 or later). ChatGPT on the web is not supported. For Cursor or VS Code, copy the snippet from the \"For developers\" group of Connect your AI. Frameshell's Connect button for Claude Desktop is not available on Linux: use that snippet or a developer tool.",
      more: "Claude Code, Codex and Gemini CLI: how to connect each",
    },
    plugins: {
      title: "Add extras if you want",
      body: "Plugins are optional. Open the <strong>Plugins</strong> view in the sidebar to see what each one needs, costs and downloads, then install it with one click. Your AI can suggest one; nothing is installed without your yes.",
      whisperName: "whisper.cpp transcription",
      whisper: "Subtitles from speech",
      hyperframes: "HTML titles and animations",
      remotion: "Remotion (React) compositions",
      developers: "For developers: the same plugins install from a terminal with <code>frameshell plugin install</code>.",
    },
    ask: {
      more: "How to connect each AI",
      title: "Ask for your edit",
      body: "In your AI app, describe the video you want, like you would to an editor. With your project open in Frameshell, the AI edits it and you watch every change in the preview and the timeline. The terminal inside Frameshell is optional; it starts folded.",
    },
  },
  oss: {
    marker: "Open source",
    title: "Open source,<br />Apache 2.0.",
    lede: "Frameshell is free and built in the open. The specification, the decisions behind it and every release live on GitHub.",
    star: ["Star the repo", "Follow releases and the roadmap."],
    contribute: ["Contribute", "Pick an open issue. Commits are signed off under the DCO, no CLA."],
    bug: ["Report a bug", "It's alpha. Rough edges are expected; tell us where."],
    changelog: ["Changelog", "What changed in each version."],
  },
  footer: {
    docs: "Docs",
    faq: "FAQ",
    nav: "Footer",
    spec: "Specification",
    mcp: "MCP server",
    license: "License",
    signing: "Code signing policy",
    privacy: "Privacy",
    legal: 'Apache License 2.0. "Frameshell" and its logo are trademarks of the project; forks must use a different name.',
  },
  ruler: { label: "Sections" },
  // Read by the client scripts from the page's #i18n JSON.
  agents: {
    meta: {
      title: "Connect your agent: Frameshell",
      description:
        "How to connect an AI to Frameshell, step by step: Claude Desktop and the ChatGPT desktop app in one click from the app, then the developer tools Claude Code, Codex, Gemini CLI, OpenCode and Pi. What each needs and the first things to ask.",
    },
    marker: "Agents",
    title: "Connect your agent.",
    lede: "Frameshell has no AI of its own. You bring the AI app you already use, or pick one below; it edits the video while you watch it in the app. Set it up once and it works in every project.",
    groups: {
      desktop: {
        title: "Desktop apps",
        body: "The easiest way, and the one to start with: you chat in the app you already know, and connecting it is one click in Frameshell. No terminal.",
      },
      developers: {
        title: "For developers",
        body: "Command-line agents that run in a terminal, in the one inside Frameshell or any other. They need a little more setup.",
      },
    },
    pick: {
      title: "Which one?",
      body: "All of them can edit your video. The difference is the app you talk to it in and the account it needs.",
      head: ["Agent", "You talk to it in", "Account it needs"],
      rows: [
        ["Claude Desktop", "Claude's chat app. No terminal.", "A Claude account"],
        ["ChatGPT desktop app", "ChatGPT's app for your computer. No terminal.", "A ChatGPT account; its MCP use may need a paid plan or its Codex mode (not confirmed)"],
        ["Claude Code", "The terminal inside Frameshell", "Claude Pro, Max, Team or Enterprise, or an Anthropic API key"],
        ["Codex", "The terminal inside Frameshell", "ChatGPT Plus, Pro or Business, or an OpenAI API key"],
        ["Gemini CLI", "The terminal inside Frameshell", "A Gemini API key or a paid Google plan"],
        ["OpenCode", "The terminal inside Frameshell", "An account with any model provider it supports"],
        ["Pi", "The terminal inside Frameshell", "An account with any model provider it supports"],
      ],
      note: "New to all this? Start with Claude Desktop or the ChatGPT desktop app, whichever account you have: no terminal, one click in Frameshell.",
    },
    terminal: {
      title: "The terminal inside Frameshell is optional",
      body: "It starts folded in new projects: click the rail with the terminal mark on the right of the window, or choose <strong>View → Terminal</strong> (Ctrl+\\ on Windows and Linux, Cmd+\\ on macOS). The shell starts the first time you open it. The developer agents below run there. Above the terminal, the <strong>Talk to an agent</strong> panel lists the agents you have, each with a button to start it, and types the install command of the ones you lack. The <code>frameshell</code> command is already there for the agent to use.",
    },
    sections: [
      {
        id: "claude-desktop",
        group: "desktop",
        name: "Claude Desktop",
        tag: "Easiest",
        intro: "You chat with Claude in its own app, and it edits the project open in Frameshell through Frameshell's MCP connection.",
        steps: [
          {
            title: "Install Claude",
            body: 'Download it from <a href="https://claude.com/download">claude.com/download</a> and sign in. Open it once, so it makes its settings folder: Frameshell offers Connect only after that. macOS and Windows; on Linux there is a beta for Ubuntu and Debian.',
            cmds: [],
          },
          {
            title: "Connect Frameshell to Claude",
            body: "In Frameshell, open a project and click <strong>Connect your AI</strong> in the window's title bar (or the card on the welcome screen), then <strong>Connect</strong> on the Claude Desktop card. Frameshell adds itself to Claude's settings, keeps everything else there as it is, and saves a copy of the file first. <strong>Disconnect</strong> takes it out again. This needs Frameshell 0.19 or later; with Frameshell 0.8 to 0.18, click <strong>Connect Claude Desktop</strong> above the terminal instead. Frameshell's Connect button for Claude Desktop is not available on Linux; use the next step there.",
            cmds: [],
          },
          {
            title: "Or add it by hand",
            body: "On Linux, or with a Frameshell version before 0.8: in Frameshell choose <strong>File → Install 'frameshell' Command in PATH</strong> (the .deb package has it already). Then in Claude open <strong>Settings → Developer → Edit Config</strong>, put this in the file, keeping anything already in <code>mcpServers</code>, and save:",
            cmds: [
              { os: "macOS", cmd: '{ "mcpServers": { "frameshell": { "command": "/usr/local/bin/frameshell", "args": ["mcp"] } } }' },
              { os: "Windows", cmd: '{ "mcpServers": { "frameshell": { "command": "cmd", "args": ["/c", "%LOCALAPPDATA%\\\\Frameshell\\\\desktop\\\\bin\\\\frameshell.cmd", "mcp"] } } }' },
              { os: "Linux", cmd: '{ "mcpServers": { "frameshell": { "command": "/usr/bin/frameshell", "args": ["mcp"] } } }' },
            ],
          },
          {
            title: "Restart Claude",
            body: "Quit Claude completely and open it again. Frameshell then shows among its connectors. In 0.19 or later, <strong>Open Claude Desktop</strong> on the card starts Claude for you and copies a starter phrase to paste into the chat; <strong>Download Claude Desktop</strong> shows when the app looks not installed.",
            cmds: [],
          },
          {
            title: "Try it",
            body: "With your project open in Frameshell, ask Claude: <em>“What videos does my Frameshell project have?”</em> Claude works on the project of the Frameshell window you used last. It also reads Frameshell's own guide through the connection, so you do not have to explain the tool, and it offers options before it installs, downloads or spends anything. With versions before 0.8, tell it where the project is.",
            cmds: [],
          },
        ],
      },
      {
        id: "chatgpt-desktop",
        group: "desktop",
        name: "ChatGPT desktop app",
        tag: "",
        intro: "You chat with ChatGPT in OpenAI's app for your computer. Frameshell adds itself to the MCP servers setting the app shares with Codex. This needs Frameshell 0.19 or later, and we know of no ChatGPT desktop app for Linux; there, use a developer tool below.",
        steps: [
          {
            title: "Install ChatGPT",
            body: 'Download the app from <a href="https://chatgpt.com/download">chatgpt.com/download</a>, sign in, and open it once so it makes its settings folder: Frameshell offers Connect only after that.',
            cmds: [],
          },
          {
            title: "Connect Frameshell to ChatGPT",
            body: "In Frameshell, click <strong>Connect your AI</strong> in the project window's title bar, then <strong>Connect</strong> on the ChatGPT card. Frameshell changes only its own entry in the settings file and saves a copy first. <strong>Disconnect</strong> removes it. Connecting Codex CLI connects this app too, and the other way around: they share one file.",
            cmds: [],
          },
          {
            title: "Restart ChatGPT",
            body: "Quit the app completely and open it again. <strong>Open ChatGPT</strong> on the card starts it and copies a starter phrase to paste into the chat; <strong>Download ChatGPT</strong> shows when the app looks not installed.",
            cmds: [],
          },
          {
            title: "What we could not verify",
            body: "Whether the ChatGPT desktop app uses these MCP servers in an ordinary chat, or only in its Codex mode, depends on the app and your plan, and we have not confirmed it. If your chats do not see Frameshell, try the Codex mode. <strong>ChatGPT on the web is not supported</strong>: it can only reach servers on the public internet, and Frameshell runs on your computer.",
            cmds: [],
          },
        ],
      },
      {
        id: "claude-code",
        group: "developers",
        name: "Claude Code",
        tag: "",
        intro: "Anthropic's agent for the terminal. It finds the Frameshell skill in your project by itself.",
        steps: [
          {
            title: "Install it",
            body: "Paste one line in a terminal: Terminal on macOS, PowerShell on Windows. It needs no other software.",
            cmds: [
              { os: "macOS, Linux", cmd: "curl -fsSL https://claude.ai/install.sh | bash" },
              { os: "Windows", cmd: "irm https://claude.ai/install.ps1 | iex" },
            ],
          },
          {
            title: "Start it in Frameshell",
            body: "Open your project, then open its terminal (click the rail on the right, or <strong>View → Terminal</strong>), type <code>claude</code> and press Enter. The first time, it opens your browser to sign in.",
            cmds: [],
          },
          {
            title: "Ask",
            body: "<em>“Remove the silences and the takes I repeated.”</em> It asks before running commands; from Frameshell 0.7, new projects let it run Frameshell's own without asking.",
            cmds: [],
          },
        ],
      },
      {
        id: "codex",
        group: "developers",
        name: "Codex",
        tag: "",
        intro: "OpenAI's agent for the terminal. It reads the project's AGENTS.md, which points it at the Frameshell skill.",
        steps: [
          {
            title: "Install it",
            body: "Paste one line in a terminal.",
            cmds: [
              { os: "macOS, Linux", cmd: "curl -fsSL https://chatgpt.com/codex/install.sh | sh" },
              { os: "Windows", cmd: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' },
            ],
          },
          {
            title: "Start it in Frameshell",
            body: "In the project's terminal type <code>codex</code>. Choose <strong>Sign in with ChatGPT</strong> the first time.",
            cmds: [],
          },
          {
            title: "Ask",
            body: "In a project made before Frameshell 0.7, start with <em>“Read .claude/skills/frameshell/SKILL.md first.”</em> Newer projects tell it themselves.",
            cmds: [],
          },
        ],
      },
      {
        id: "gemini",
        group: "developers",
        name: "Gemini CLI",
        tag: "",
        intro: "Google's agent for the terminal. It reads the project's GEMINI.md. Google replaced it with Antigravity CLI for free accounts in June 2026; with an API key or a paid plan it keeps working.",
        steps: [
          {
            title: "Install it",
            body: "With Homebrew on macOS, or with npm where Node.js is installed.",
            cmds: [
              { os: "macOS", cmd: "brew install gemini-cli" },
              { os: "Any", cmd: "npm install -g @google/gemini-cli" },
            ],
          },
          {
            title: "Start it in Frameshell",
            body: "In the project's terminal type <code>gemini</code> and choose how to sign in.",
            cmds: [],
          },
          {
            title: "Ask",
            body: "As with Codex, a project made before Frameshell 0.7 needs <em>“Read .claude/skills/frameshell/SKILL.md first.”</em>",
            cmds: [],
          },
        ],
      },
      {
        id: "opencode",
        group: "developers",
        name: "OpenCode",
        tag: "",
        intro: "An open source agent that works with many model providers. It loads the Frameshell skill from the project by itself.",
        steps: [
          {
            title: "Install it",
            body: "Paste one line in a terminal. On Windows, Scoop or Chocolatey install it too.",
            cmds: [
              { os: "macOS, Linux", cmd: "curl -fsSL https://opencode.ai/install | bash" },
              { os: "Windows", cmd: "scoop install opencode" },
            ],
          },
          {
            title: "Start it and pick a model",
            body: "In the project's terminal type <code>opencode</code>, then <code>/connect</code> to sign in to a provider and <code>/models</code> to choose one.",
            cmds: [],
          },
          {
            title: "Ask",
            body: "<em>“Add subtitles from what is said.”</em>",
            cmds: [],
          },
        ],
      },
    ],
    advanced: {
      title: "For advanced users: Pi",
      body: "Pi is a small open source agent that works with many providers. <strong>It runs commands without asking first</strong>, so it can change or delete files on its own. Use it if you are comfortable with that, or inside a container.",
      cmds: [
        { os: "macOS, Linux", cmd: "curl -fsSL https://pi.dev/install.sh | sh" },
        { os: "Windows", cmd: 'powershell -c "irm https://pi.dev/install.ps1 | iex"' },
      ],
      after: "In the project's terminal type <code>pi</code>, then <code>/login</code>. It reads AGENTS.md; in older projects, ask it to read <code>.claude/skills/frameshell/SKILL.md</code> first.",
    },
    asks: {
      title: "Things to ask",
      body: "Talk to it like you would to an editor. It works in steps and you see each one on the timeline.",
      items: [
        "Remove the long pauses and the takes I repeated.",
        "Add subtitles, two words at a time, at the bottom.",
        "Make a vertical version for Reels and TikTok.",
        "Put a title card with the episode name at the start.",
        "Export it for YouTube.",
        "Make a video from this audio, with subtitles over a background.",
        "Direct the interview: show whoever is talking, both of them when they answer each other.",
        "Make a YouTube thumbnail from the frame at 0:04, with the episode title big.",
      ],
      undo: "Changed your mind? Open History in Frameshell and revert any change, yours or the agent's.",
    },
    windows: {
      title: "Windows: the first start",
      body: "Frameshell is not signed for Windows yet, so the first time Windows protects you with a blue SmartScreen window. Click <strong>More info</strong>, then <strong>Run anyway</strong>. It asks once.",
    },
    trouble: {
      title: "If something does not work",
      items: [
        "<strong>“frameshell: command not found”</strong> outside Frameshell: choose File → Install 'frameshell' Command in PATH, then open a new terminal.",
        "<strong>The agent does not know Frameshell:</strong> start it from the terminal inside Frameshell, in the project folder, or ask it to read <code>.claude/skills/frameshell/SKILL.md</code>.",
        "<strong>Claude Desktop or ChatGPT does not list Frameshell:</strong> open Connect your AI and check its card says Connected (if it says Frameshell is set up with another command, choose Connect again), then quit the app completely and open it again. If the card says the app's settings file is not valid, fix or remove that file first; if it says it could not change the settings, read the reason it gives.",
        "<strong>Anything else:</strong> run <code>frameshell doctor</code> in the project's terminal and send what it prints in a GitHub issue.",
      ],
      issues: "Open an issue",
    },
  },
  docs: {
    meta: {
      title: "Docs: Frameshell",
      description:
        "How to do everything in Frameshell: install it, connect your AI, make your first edit, and guides for subtitles, shorts, multicam, music, voiceover, colour, export and more. Plus answers to common questions.",
    },
    marker: "Docs",
    title: "Docs.",
    lede: "Everything you can do in Frameshell, in the order you will need it. You ask your AI for the edit in your own words; these pages tell you what to ask and where to look in the app.",
    nav: "Docs pages",
    onThisPage: "On this page",
    sections: {
      start: "Getting started",
      concepts: "How it works",
      guides: "Guides",
      reference: "Reference",
      help: "Help",
    },
    prev: "Previous",
    next: "Next",
    edit: "Edit this page on GitHub",
    titleSuffix: "Frameshell docs",
  },
  runtime: {
    copy: "Copy",
    copied: "Copied",
    downloadFor: { mac: "Download for macOS", windows: "Download for Windows", linux: "Download for Linux" },
    kept: "{kept} s kept of {total} s",
    you: "you",
    revert: "Revert",
    revertOf: 'Revert "{what}"',
  },
};

export type Dict = typeof en;
export type Runtime = Dict["runtime"];
