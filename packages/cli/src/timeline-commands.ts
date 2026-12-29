import type {
  CaptionsSetResult,
  ClipReframeResult,
  ClipTextFitResult,
  ClipZoomResult,
  ClipVerifyResult,
  CleanupResult,
  ConfigOperation,
  DaemonConnection,
  ChromaDetectResult,
  GradeAnalyzeResult,
  ClipCompareResult,
  GradeCompareResult,
  GradeLooksResult,
  HistoryResult,
  MarkerListResult,
  MulticamCreateResult,
  MulticamDirectResult,
  MulticamFacesResult,
  MulticamGalleryResult,
  MulticamTurnsResult,
  MusicCandidatesResult,
  MusicGridResult,
  MusicPickResult,
  MusicShapeResult,
  MusicFitResult,
  MethodName,
  MethodResult,
  OperationResult,
  Progress,
  TimelineProblem,
  TimelineView,
  TrackDuckResult,
  TrackSummary,
} from "@frameshell/protocol";
import { timeRefOf } from "@frameshell/protocol";
import { VOICE_PRESET_NAMES, findLook, glassOf, lookGrade, lookNames, parseAspect, resolveStyle, resolveSubtitleStyle, voiceChainOf, voicePreset } from "@frameshell/schema";

/** Usage text of the timeline commands, appended to the CLI help. */
export const TIMELINE_USAGE = `Timeline (all accept --timeline <id>, default main; times in seconds, snapped to the frame grid;
mutations print the new revision):
  timeline show [--json]       Tracks and clips with ids, start/end, in/out (--json: compact dump)
  track list                   Tracks in stacking order (first video track = bottom layer)
  track add <video|audio|subtitles> [--name n] [--follows <track>] [--index n] [--preset p] [--position pos]
           [--entry none|chars|words|line] [--keyword-color #rrggbb|none] [--keyword-scale 1-2]
  track set <track> [--name n | --clear-name] [--index n] [--follows <track>] [--preset p] [--position pos]
           [--entry none|chars|words|line] [--keyword-color #rrggbb|none] [--keyword-scale 1-2]
           [--gap from-to … | --clear-gaps] [--muted | --unmuted] [--hidden | --shown] [--locked | --unlocked] [--behind <plate track> | none]
           [--format <id> [--reset]]
                               --muted silences a video, audio or program track; --hidden leaves a video or
                               program track's pictures out of export and preview (its sound still plays);
                               --locked protects the track's clips: edits to them are refused, cuts and ripples over
                               every track leave it alone (ask the person before --unlocked);
                               --behind puts a video track's pictures behind the person in front on a lower video
                               track (export makes the plate's subject matte when missing; not in the preview yet).
                               --format <id> (a format other than the primary) sets a subtitle track's style
                               fields in that format only; --reset first drops that format's style
  track remove <track> [--force]
  captions set <track> (--text "…" | --file path) [--from <time>] [--to <time>] [--replace]
                               Hand-chunked captions on a subtitle track: one phrase per line, chunks (one cue each)
                               split by |, the phrase's one keyword between asterisks, e.g.
                               'No need to | open any | *editor*'. Covers the words the track shows between --from
                               and --to, matched by position (a lost or repeated word fails). --replace drops the
                               track's other phrases (alone: clears them)
  clip add <track> [asset] [--start s] [--in s] [--out s | --duration s] [--speed x]
           [--type media|timeline|<adapter>] [--source path] [--props json]
           [--gain dB] [--muted] [--audio-fade-in ms] [--audio-fade-out ms] [--x px] [--y px] [--scale k]
           [--opacity 0-1] [--rotation deg] [--crop-left f] [--crop-top f] [--crop-right f] [--crop-bottom f]
           [--script-ref ref] [--ripple [--ripple-track <track>…]] [--snap] [--snap-window s]
  clip move <clip> [--start s] [--track <track>]
  clip copy <clip> [--start s] [--track <track>] [--ripple [--ripple-track <track>…]]
                               A second one with everything set on it; default place: right after the original
  clip trim <clip> [--in s | --start s] [--out s | --end s] [--ripple [--ripple-track <track>…]]
           [--no-snap] [--snap-window s]
  clip split <clip> --at s
  clip remove <clip>
  clip key <clip> --prop x|y|scale|opacity|gain --at s [--value v] [--ease linear|in|out|in-out] [--remove] [--clear]
           [--format <id>]
                               Keyframe: --at is timeline seconds inside the clip; --value defaults to what plays
                               there now. --remove deletes the key at --at; --clear (no --at) every key of --prop.
                               --format <id> keys x, y, scale or opacity in that format only; with --clear the
                               clip moves there as in the primary again
  clip reframe <clip> [--format 9x16|<id>] [--person <id|name> | --anchor 0-1]
                               Frame a video clip for another aspect (default 9x16, for reels), keeping a face in
                               it: scales the picture to cover the frame and positions it so the face sits centered,
                               30 % from the top, never showing outside the picture. Looks at 2 frames per second
                               of the clip's own stretch (first run downloads the YuNet face detector, about 33 MB),
                               follows the largest face and writes x/y keys only where it moves (a face that never
                               moves gives a static placement). --person follows that person's face from the cached
                               people scan instead; --anchor (0 left edge, 1 right edge) fixes the picture's
                               horizontal position with no face detection. Replaces the clip's x, y and scale; one
                               transaction, revert undoes it. Correct the keys with clip key or in the app.
                               --format with a format id of the project other than the primary (format list) writes
                               the framing into the clip's override there only; the clip and the other formats keep
                               theirs. An aspect (9:16 always is one) frames the clip itself, for every format
  clip zoom <clip> --follow pointer [--scale 1.1-4] [--pointer <file>]
                               Zoom a screen recording to where the action is: pushes in where the mouse pointer
                               rests (0.8 s or more in one spot) and eases back out when it moves on, from the
                               pointer track Shoot records next to each screen file. Rests close together share one
                               zoom that glides between them; quick moves never zoom. --scale is the zoom factor
                               over the clip's own scale (default 1.8); --pointer reads another track of the same
                               shape. Writes scale, x and y keys (replacing the clip's own), one transaction,
                               revert undoes it. Correct the keys with clip key or in the app. A Shoot screen
                               shot: its screen file is placed over it (muted, new track Screen zoom), then zoomed
  clip freeze <clip> --at <seconds> [--duration 2]
                               Hold the frame shown at that timeline time: the clip is split there and a still of it
                               (a new PNG in assets/) goes in between, silent. What starts later on every unlocked
                               track moves right; music playing across goes on. One transaction, revert undoes it
  clip reverse <clip>          Play a media clip backwards, picture and sound: its stretch is written reversed as a new
                               file in assets/ and the clip plays it, same place, length and settings. At most 10
                               minutes of the file; revert gives the original back
  clip stabilize <clip> [--strength light|normal|strong]
                               Take the shake of the hand out of a video clip: its stretch is written steadied as a new
                               file in assets/ and the clip plays it, same place, length, settings and words. Slow
                               camera moves stay. The picture is enlarged as little as needed, at most 5 % (light),
                               12 % (normal, default) or 25 % (strong). For another strength, revert first
  clip verify <clip> [--probes n] [--tolerance 0-255]
                               Check that a generated clip (a motion clip, any adapter with a live preview) paints
                               a pure function of time: captures --probes frames (default 12, 2 to 48) at
                               (i + 0.37) x duration / n of the clip, each twice, cold (a fresh page seeks to the
                               time) and after a reseek (the page shows an unrelated probe first), and compares
                               the pixels: more than --tolerance of 255 on a channel (default 2) fails, exit 1,
                               naming the worst frame, pixel and element. Also warns when every probe is the same
                               picture (the clip never moves). Takes up to a minute; writes nothing, renders nothing
  clip text-fit <clip> [--props json] [--at s,s,...]
                               Check that every line of text of a generated clip fits its box and the frame:
                               opens its live page at the project resolution, seeks to --at (composition seconds,
                               1 to 12; default 50, 70 and 90 percent of the clip, once the words have settled)
                               and measures each visible element with text of its own. Text past the frame edge is
                               outside; text past the box that holds it (a button, a fixed-width line) overflows.
                               --props tries props over the clip's own for the check only (another language:
                               --props '{"cta":"Pruébalo hoy"}'); nothing is written or rendered. Exit 1 when
                               something does not fit. Words drawn on a canvas or in SVG are not measured
  chroma detect <clip> [--at s] [--point x,y]
                               Read the colour of a green or blue screen off a media clip's source picture: along the
                               picture's edges, or at --point (fractions of the frame, e.g. 0.1,0.2). --at (timeline
                               seconds) picks the frame, default the clip's middle. Prints the colour and the clip set
                               command that keys it. Changes nothing
  grade analyze <clip> [--at s | --from s --to s] [--samples n]
                               Measure the clip's source picture (before its own grade) with ffmpeg signalstats and
                               suggest a bounded correction: exposure, white balance, contrast, saturation, in the
                               fields of clip set --grade-*. A generated clip is measured from its draft render (made
                               when missing); one with transparency and a nested timeline are refused, see grade
                               compare. --at (timeline seconds) measures one frame; --from and
                               --to a range, --samples frames spread over it (default 8, 1 to 32); none: the whole
                               clip. Prints the levels, why each number, and the clip set command to apply it.
                               Changes nothing; judge it by eye with frame (a sunset is meant to be warm)
  grade looks                  The built-in looks (warm, cool, filmic, punchy, faded, mono) with what each does and its
                               numbers: plain grade numbers in one table, no LUT files. Keep one with clip set --grade-look
  grade compare <clip> --look [name:]field=value[,...] [--look ...] [--at s] [--out file.png] [--tile-width px]
                [--format id]
                               Render one frame of a media, generated or nested timeline clip under up to 16 looks
                               next to a neutral baseline (and its current grade) as one labelled PNG, through the
                               export frame path. A look is a whole
                               grade: exposure, temperature, tint, contrast, saturation, lut, lut-mix (left out =
                               neutral), e.g. --look warm:temperature=0.25,saturation=1.1; a bare built-in look name is
                               a look (--look warm), and look=<name> starts one from it (--look mine:look=warm,saturation=1.1,
                               the fields given win). --at picks the frame (default
                               the clip's middle); --out the image (default .frameshell/grade/compare-<clip>-<frame>.png);
                               --tile-width 160 to 960 (default 480). Prints the clip set command that keeps each look.
                               Changes nothing
  clip compare <clip> --look [name:]key=value[,...] [--look ...] [--at s] [--out file.png] [--tile-width px] [--format id]
               [--final [--yes]]
                               Render one frame of a generated clip (blender, hyperframes, ...) under up to 11 variants next
                               to the clip as it is, as one labelled PNG, through the export frame path. A variant is
                               props merged over the clip's own (key=value, JSON values but scene and camera always text;
                               key=null drops one) and/or source=<project path>: --look dusk:scene=Dusk,
                               --look close:camera=Close,scene=Dusk,
                               --look b:source=scenes/hero-b.blend; a whole look as JSON: --look '{"name":"x","props":{...}}'.
                               --at picks the frame (default the clip's middle); --out the image (default
                               .frameshell/looks/compare-<clip>-<frame>.png); --tile-width 160 to 960 (default 480).
                               Each variant not rendered before renders first (a Blender clip: its draft, the clip's
                               whole part, so use a short one). --final draws each tile from a final instead (Cycles: a
                               final of that one frame per variant, unless its whole final is cached); over 5 minutes
                               estimated it is refused until --yes, which you pass only once the person agreed. Prints
                               the clip set command that keeps each variant's props. Changes nothing
  clip set <clip> [--speed x [--ripple [--ripple-track <track>…]]] [--gain dB] [--muted | --unmuted] [--audio-fade-in ms] [--audio-fade-out ms]
           [--x px] [--y px] [--scale k] [--opacity 0-1] [--props json] [--elements json | --clear-elements]
           [--rotation deg] [--crop-left f] [--crop-top f] [--crop-right f] [--crop-bottom f] [--clear-crop]
           [--voice | --voice-preset name | --audio-effects json | --clear-audio-effects]
           [--script-ref ref | --clear-script-ref]
           [--glass] [--backdrop-blur px] [--backdrop-saturate x] [--backdrop-dim 0-1] [--clear-backdrop]
           [--chroma-key #rrggbb | auto] [--chroma-tolerance 0-0.95] [--chroma-softness 0-1] [--chroma-spill 0-1]
           [--clear-chroma-key]
           [--grade-exposure stops] [--grade-temperature -1..1] [--grade-tint -1..1] [--grade-contrast x]
           [--grade-look name] [--grade-saturation x] [--grade-lut file.cube | none] [--grade-lut-mix 0-1] [--clear-grade]
           [--motion-blur] [--motion-blur-shutter deg] [--motion-blur-samples n] [--motion-blur-blend linear|srgb]
           [--clear-motion-blur] [--vignette 0-1] [--vignette-radius 0-1.5] [--vignette-softness 0-1] [--clear-vignette]
           [--grain 0-1] [--grain-size 1-4] [--grain-seed n] [--clear-grain] [--blend mode | normal]
           [--format <id> [--x px] [--y px] [--scale k] [--opacity 0-1] [--props json] [--elements json]
           [--hidden | --shown] [--reset]]
                               --rotation turns a media clip's picture clockwise about its center; --crop-* cut
                               fractions (0 to below 1) off its sides, and the sides not given go back to 0
                               --format <id> (a format other than the primary, see format list) sets the clip in
                               that format only, where its automatic layout is wrong: placement, a generated clip's
                               props and elements, --hidden (no picture there, its sound still plays); --reset
                               first drops what that format had. Timing and sound are every format's
                               --audio-fade-in/--audio-fade-out ms: equal-power sound ramps at a media clip's
                               start/end, sample-accurate (not whole frames), e.g. 12 to de-click a cut; 0 removes
                               --voice writes the style's voice chain (style.json sound.voice; by default high-pass
                               85 Hz, denoise floor -30 dB reduction 8 dB, compressor -20 dB 2.5:1 attack 8 ms
                               release 140 ms makeup +2 dB) as explicit audio effects; --audio-effects replaces the list, e.g.
                               '[{"kind":"highpass","frequency":90}]'. --voice-preset clear|podcast|noisy-room writes a
                               named chain instead: clear (easier to follow), podcast (denser, steady), noisy-room
                               (twice the noise reduction). Media clips only; baked in the background.
                               --glass gives a generated clip on an upper track the style's glass backdrop (style.json
                               glass; by default blur 46 px, saturate 1.45, dim 0.55): what is below the clip is
                               blurred, saturated and dimmed where the clip shows. Glass is a style choice, never a
                               default. --backdrop-* set one number each, over --glass (blur = Gaussian sigma in project px)
                               --chroma-key makes a green or blue screen transparent (ADR 0057): the screen's colour as
                               filmed, or auto to read it off the clip (chroma detect). Put the background on a track
                               below. --chroma-tolerance (default 0.6) higher clears shadows and creases, lower gives
                               back holes in the person; --chroma-softness (0.25) widens the edge; --chroma-spill (1)
                               takes the screen's tint off what stays. Media clips only; --clear-chroma-key removes it
                               --grade-* colour-grade a media, generated or nested timeline clip on a video track, one
                               number each, merged into its grade: exposure in stops, white balance (temperature -1 cool
                               to 1 warm, tint -1 green to 1 magenta), contrast and saturation factors (1 = unchanged),
                               then a 3D .cube LUT (project file, up to 65 points, Rec.709 input; none removes it) at
                               --grade-lut-mix (default 1). A nested timeline clip's grade follows the grades of the
                               clips inside it. Export and the preview apply the same table; --clear-grade removes it.
                               --grade-look warm|cool|filmic|punchy|faded|mono writes that built-in look's five numbers
                               into the clip's grade (a copy: grade looks lists them); explicit --grade-* flags win over it
                               --motion-blur blurs a generated clip's moves like a camera (ADR 0041): each frame is the
                               average of --motion-blur-samples pictures (default 8, 1 to 64) across a shutter of
                               --motion-blur-shutter degrees (default 180, centred on the frame), averaged in linear light
                               (--motion-blur-blend srgb for the After Effects look). The clip re-renders, about samples
                               times as long as sharp; --clear-motion-blur turns it off
                               --vignette darkens a media or generated clip's own picture towards its edges (ADR 0043):
                               strength 0 none to 1 black (default 0.35), full at --vignette-radius half-diagonals from
                               the centre (default 1 = the corners), falling off over --vignette-softness (default 0.6,
                               0 a hard edge). Merged into its vignette; after the grade, before transitions. Export and
                               the preview draw the same falloff; --clear-vignette removes it
                               --grain adds film grain to a media or generated clip's own picture (ADR 0043): amount 0
                               none to 1 strong (default 0.35), grains --grain-size project px wide (default 1.5; above 1
                               also softer), pattern from --grain-seed (default: a hash of the clip id). Merged into its
                               grain; after the grade and vignette, before transitions. A timeline frame always gets the
                               same grain, repeating every 64 frames. Never on screen recordings, UI or text;
                               --clear-grain removes it
                               --blend mixes a media or generated clip on an upper track with the picture below it
                               instead of covering it (ADR 0059): multiply, darken, color-burn (darker); screen, lighten,
                               color-dodge (lighter: screen drops the black of light leaks, sparks or smoke); overlay,
                               soft-light, hard-light (contrast, textures); difference. --opacity sets how much; normal
                               removes it
  multicam create <asset> <asset>… [--name <angle>…] [--mic-file <file>…] [--mic-name <n>…] [--sound <s>…]
                  [--group-name n]
                               One video file per camera or person: measures every file's offset against all the
                               others by audio cross-correlation, adds a group, a program track and one grid shot
                               over the cameras' length. Prints every file's confidence; below 0.5 the file is not
                               shifted and a warning says so. --name once per file, in order (default: file name).
                               Separate mic files: --mic-file once per mic (any start time; --mic-name names them).
                               --sound once per camera, in order: a mic number (1 = first --mic-file), none (wide
                               camera, no sound) or camera (its own file); default: camera n takes mic n. One mic
                               may serve several cameras
  multicam gallery <asset> [--name <tile>…] [--group-name n] [--at s] [--into <group> [--mic <mic id> | none]]
                               One gallery-view call recording (Zoom, Meet, Teams): finds the tile grid by its
                               gutters on frames sampled over the whole file, adds one angle per tile (a crop of the
                               same file, rows top to bottom, each left to right), a program track and one grid shot.
                               The file's sound plays once, through one group mic all tiles share. Prints each tile's
                               crop and confidence and every layout change (someone joins, a screen share) with its
                               time; the tiles follow the layout held longest, or the one playing at --at. --name
                               once per tile, in that order (default Tile 1, Tile 2…). Fix a tile with multicam angle
                               --crop-*. --into: add the tiles to an existing group that has <asset> as an angle (a
                               call recorded in the Shoot view), at its offset, keeping its shots; --mic picks the
                               group mic they are heard through (the call's system audio), default that angle's sound
  multicam offset <group> <angle> <seconds>
                               Fix one angle's sync by hand: the group second at which its file's time 0 plays
                               (absolute, >= 0; a smaller number plays the angle earlier)
  multicam angle <group> <angle> [--name n] [--crop-left f] [--crop-top f] [--crop-right f] [--crop-bottom f]
                 [--clear-crop] [--gain dB] [--muted | --unmuted] [--mic <mic id> | camera | none] [--screen | --no-screen]
                 [--speaker s1 | --clear-speaker]
                               Rename an angle, crop its picture (fractions cut off each side, 0 to below 1), set
                               its sound under every shot, pick where it is heard (a mic of the group, camera: its
                               own file, or none; with a mic, gain and mute belong to the mic) or mark it a screen
                               share (--screen: shown by screen and pip shots while it moves, never as a speaker), or
                               name the transcript speaker whose words are its turns (a file or mic people share;
                               transcribe --speakers on that sound's file first)
  multicam mic <group> <mic> [--name n] [--offset s] [--gain dB] [--muted | --unmuted]
                               Fix a separate mic: rename it, set the group second at which its file's time 0 plays
                               (absolute, >= 0) or its sound under every shot
  multicam reframe <group> <angle> (--time <time> | --at s) [--x f] [--y f] [--remove]
  multicam reframe <group> <angle> --clear
                               Keep a face in frame when a tile cuts the angle's picture (solo and two-up shots of a
                               9:16 export of 16:9 cameras): a key at timeline second --time (or group second --at)
                               centering the cut on --x/--y (fractions of the picture, 0 left/top, 1 right/bottom;
                               omitted: the point there now). The point moves in a straight line between keys and
                               holds outside them. --remove deletes the key in that frame, --clear every key
  multicam faces <group> [<angle>…] [--replace]
                               Propose reframe keys from faces: looks at 2 frames per second of each angle (default:
                               every angle that is not a screen), follows the largest face in its crop and writes keys
                               where it moves, in one transaction (one revert undoes it). Skips angles that already
                               have keys unless --replace. First run downloads ONNX Runtime and the YuNet face
                               detector (about 33 MB). Correct the keys with multicam reframe or in the app
  multicam paint <group> [<angle>] --from s --to s (--speaking [--alone] | --silent | --measured)
                               Correct who speaks by hand, on the group clock: --speaking marks the angle as
                               speaking from --from to --to (--alone: everyone else that can speak is silent
                               there), --silent as not speaking, whatever its sound says; --measured takes the range
                               back to the measured turns (no <angle>: every angle). Painted turns replace the
                               measured ones for multicam turns and direct, and revert undoes them
  shot set <shot> [--layout solo|two-up|grid|screen|pip] [--angles a,b,…] [--corner top-left|top-right|bottom-left|bottom-right]
                               Change a shot's layout and the angles it shows, in layout order. Only --layout: the
                               angles are kept, cut or filled from the group; only --angles: the layout follows the
                               count when it does not fit (1 solo, 2 two-up, more grid). screen shows one angle whole,
                               with bars; pip takes the screen first, then the speaker as an inset in --corner (default
                               bottom-right)
  multicam turns <group>       Who speaks when: every angle's speaking turns on the group clock, from that angle's own
                               mic (a voice heard in another person's mic does not count; people talking at once
                               overlap), or from transcript speakers for angles sharing a file or naming a speaker.
                               Read-only; --json gives {turns: [{angle, name, start, end}], duration, warnings, speakers}
  image cutout <clip> --mask <png>
                               Image projects: cut a part of a photo out as a new layer right above it, exactly over
                               it. <clip> is the photo's clip; --mask a grayscale PNG at the photo's pixel size, white
                               = keep (the mask of an inspect --segment point, or your own). Writes
                               assets/<photo>-cutout-<n>.png (the photo is not changed), one transaction; revert
                               removes the layer. Background removal: image cutout, then clip set <photo> --opacity 0
  direct <group> [--template interview|podcast-calm|panel-dynamic] [--rules file] [--from <time>] [--to <time>] [--replace-human]
                               Shots from who speaks, by rules (director.json at the project root on top of the
                               template, or --rules): written on the program track in one operation, each with a
                               confidence and reason. Same input, same shots. Keeps shots a person chose in the app
                               unless --replace-human. Lists the doubtful ones (--json: low)
  duck <track> --under <track>… [--depth dB] [--attack ms] [--release ms] [--threshold dBFS] [--gap s] [--level dB|style]
                               Music under a voice: writes gain keys on the clips of audio track <track> that dip
                               while someone speaks on the --under tracks (video or audio; speech = sound above
                               --threshold=-40 style, default -38 dBFS; stretches closer than --gap, default 0.6 s, merge).
                               Dip --depth dB (default 7), complete as the voice starts (--attack ms, default 40) and
                               gone --release ms after it ends (default 450). The keys are the clip's level minus
                               the dip, marked as the duck's: run it again after an edit and they are replaced, keys
                               you set with clip key stay (and are dipped too where a voice speaks). Edit the curve
                               like any gain key; a key you set is a level, not a dip. --level dB first sets the
                               static gain of each clip so the music's loudness (EBU R128, measured over the part of
                               its file the clip plays, once per part and cached) sits that many dB under the voice's
                               (about 12 is a start; --level style takes the project's sound.musicUnderVoice); a clip
                               with gain keys of its own is left alone. The settings are kept in each ducked clip
                               (audio.duck): music fit, shape and grid run the same duck again, and the level first,
                               after they change one. Revert undoes it
  transition set --at s [--kind dissolve|fade|wipe|push|iris|zoom|slats|grid|dip-cut] [--direction left|right|up|down]
           [--origin x0,y0,x1,y1] [--count n] [--duration s] [--track <track>…]
                               At the clip edge at --at on every video and audio track (--track limits): dissolve
                               (default, sound crossfades) or fade (dip through black), 0.5 s by default. wipe,
                               push and slats move or cut the picture the --direction way (default left); slats
                               uncovers it in --count strips at once (default 8, 2 to 64); iris opens it in a circle
                               from the centre of --origin (fractions of the frame, default its centre); zoom dives
                               the outgoing clip into --origin (up to 4 times larger, by its size; default the middle
                               half) while the next one grows out of it; grid shows it in square cells switching on,
                               --count across (default 12). On an upper
                               track the outgoing clip shows only where the incoming one does not, and at a nested
                               clip's edge its own tracks follow. dip-cut: a hard cut, the clip ending there darkened 40 %
                               over its last 3 frames (opacity keys; bottom video track, sound untouched). A clip's
                               start or end with nothing butted fades in or out. Short material shortens it, with a warning
  transition remove --at s [--track <track>…]
  marker add --at s --label l [--color red|orange|yellow|green|blue|purple]
                               A named point on the timeline clock (a hook, a beat to land on); labels are unique
                               ignoring case, never shaped like an id (m_…) or a grid ref (beat:8,
                               bar:2). cut moves markers after the cut with the
                               material and removes markers strictly inside the range (one on its first frame stays)
                               when it cuts every track; ripple trims and inserts move them the same way, and a ripple
                               trim removes markers inside the material it cuts away
  marker set <marker> [--at s] [--label l] [--color c | --clear-color]
                               <marker> is the id (m_…) or the label
  marker remove <marker>
  marker list                  Markers by time: id, time, label, colour
  tempo set (--clip <clip> | --bpm n [--offset s] [--meter n] | --clip <clip> --bpm n [--offset s] [--meter n])
                               The timeline's beat grid (the app draws it, bars stronger than beats; drags and
                               --snap-to land on it). --clip: follow the measured grid of that music clip
                               (run beats measure on its asset first; moving or trimming the clip moves the grid).
                               --bpm: a nominal grid for blocking a film before music exists, beat i at
                               --offset + 60 i / bpm seconds (default 0), --meter beats per bar (default 4); with
                               --clip it rides on that clip and --offset is in the clip's source seconds. Replaces
                               the whole tempo; removing the clip clears it
  tempo clear                  Remove the timeline's tempo
  tempo show                   The stored tempo and its grid on the timeline clock: bpm, bars and beats in seconds;
                               says why there is no grid yet (no beats file for the clip)
  letterbox set <aspect> [--format <id>]
                               Black bars over the whole picture, under the captions, keeping a picture of <aspect>
                               (2.39, 1.85, 4:3): top and bottom when wider than the frame, at the sides when
                               narrower. Export and the preview draw the same bars. Without --format they are the
                               primary format's; other formats re-block without bars. --format <id> (a format other
                               than the primary, see format list) sets the bars in that format only
  letterbox clear [--format <id>]
                               Remove the letterbox (of that format with --format)
  cut [track…] --from s --to s [--no-snap] [--snap-window s]
                               Remove a timeline range and close the gap on every (or the given) track
  cleanup [--pauses s | --no-pauses] [--breath s] [--retakes] [--min-confidence 0-1] [--skip id…] [--dry-run]
                               Cut dead air and false starts of a talking head: pauses between words longer than
                               --pauses (default 0.4 s) that the audio confirms are quiet, with --breath (0.1 s)
                               left on each side; --retakes also cuts the earlier attempt of a phrase said again
                               (the last take stays). --dry-run lists the candidates (kind, start, end, words,
                               reason, confidence) and changes nothing; run again without it, --skip dropping the
                               ids to leave. One transaction (\`revert\` it); candidates under --min-confidence
                               (default 0.5) are not proposed. Needs a transcript of the speech
  music fit <clip> --end <time> [--from <time>] [--hit s] [--exact] [--skip duck] [--dry-run]
                               Fit a music clip (a media clip of an audio track) to the cut: back-time it so the
                               track's own final hit lands on --end (seconds, or a marker id or label such as
                               end-card) and it plays unspliced before it; prints where the music then starts.
                               The hit is found on the track's energy (--hit s: source seconds of the file) and
                               reported with a confidence and the other strong hits. The clip slides, keeping its
                               speed: when that would start it before --from (default 0) the intro is dropped, when the
                               track is shorter than the picture the music starts late (never looped or spliced).
                               --exact keeps the start (the clip's, or --from) and changes the speed so the hit lands
                               on --end: at most 1.7 %, refused beyond it with the ends that fit; a doubtful hit
                               never does. --dry-run changes nothing. If the clip carries duck keys, duck runs again
                               in the same transaction over the other tracks with the settings the duck was run with
                               (--skip duck leaves them). The clip's start gets a 5 ms fade in (audio.fadeInMs) unless it
                               has a fade in already (--skip fade leaves it out). One transaction (revert it)
  music candidates <asset> <asset>… [--end <time>] [--from <time>] [--loudness LUFS] [--dry-run]
                               Put 2 to 7 candidate tracks under the same picture to pick by ear: each file on its own
                               new audio track Music 1..n, all muted but the first, at one loudness (EBU R128 over the
                               whole file, measured once and cached): --loudness LUFS, default the quietest file's own,
                               so none is made louder than it is. They start at --from (default 0) and play whole;
                               with --end each is fitted like music fit slides a clip (its own final hit lands on
                               --end) and they are ranked: files that cover the picture first, then by how sure the
                               hit is. A file that cannot be placed is listed and left out. --dry-run changes nothing.
                               Choose with music pick <track>. Each clip gets a 5 ms fade in (audio.fadeInMs).
                               One transaction (revert it)
  music pick <track> [--keep] [--dry-run]
                               Keep one candidate (its track id or name, e.g. "Music 2"): unmute it, rename it Music and
                               remove the other candidate tracks with their clips (--keep leaves them in place, muted).
                               A candidate you worked on (more than one clip, or a clip with speed, keys, effects, fades)
                               is never removed: it is named and left. Nothing is fitted, shaped or ducked again; music
                               fit and duck --level follow. --dry-run changes nothing. One transaction (revert it)
  music shape <clip> [--drop <time>]… [--ending <time> [--end-on-bar]] [--lead s] [--depth dB] [--hold s] [--release s] [--fade s]
                     [--build s [--build-from Hz] [--build-to Hz]] [--clear] [--dry-run]
                               Shape the level of a music clip around the picture: the music steps down BEFORE each --drop
                               (a hit: seconds, marker, beat:N / bar:N) instead of ducking after it, --depth dB (9) down,
                               complete --lead s (0.4) before it, held --hold s (0.3) after, back over --release s (0.6);
                               from --ending it fades out over --fade s (2.5; --end-on-bar stretches or shrinks it so it
                               ends on the bar start of the grid nearest to --ending + --fade, which stops the music on
                               a bar line). Gain keys marked auto "music" on the clip: running it again replaces those and
                               keeps keys set by hand; --clear removes them. Duck keys are written again after it. music
                               fit re-runs it when it moves the clip. --build s (e.g. 2) adds a rising high-pass before
                               each --drop: a highpassSweep audio effect (marked auto "music") whose cutoff climbs from
                               --build-from Hz (40) to --build-to Hz (300) over the s seconds before the hit and is out
                               of the signal again at it, so the low end returns with the hit; it sits on the file's own
                               clock, is baked like any audio effect, and a rerun replaces it. --dry-run prints the dip
                               curve. One transaction
  music grid [--to beat|bar] [--max-shift s] [--trim tail|head] [--tracks all|video] [--skip g1,…] [--dry-run]
                               Move picture cuts (two clips of a video track that meet) onto the timeline's beat grid
                               (tempo set; a LOW grid is refused): each cut off its nearest beat (--to bar: bar start) by
                               at most --max-shift s (0.25) gets an id g1, g2… and lands exactly on it. A move trims the
                               tail of the clip before the cut with ripple: later clips move on every track with no clip
                               across a cut (the music, a voice line, a background keep their timing); the next cut that
                               does not move is put back, so only the shots between change length. --trim head makes
                               it a roll edit instead (tail before the cut and head after it trimmed to the beat,
                               nothing ripples). --tracks all (default) also reads the shot changes of program tracks
                               (always a roll edit) and the entries of clips alone on upper video tracks (a title
                               appearing: the clip moves whole); --tracks video reads video cuts only. Blocked: no more
                               of the file, a clip would be empty or overlap, or a transcribed word would be cut or
                               added. Stored music shape hits follow the shots that moved (music shape runs again).
                               --dry-run lists every cut; --skip leaves moves, duck and shape out. Duck keys on the
                               music are written again. One transaction (revert it)
  cut and clip trim move edges on media with audio into the nearest pause (±0.5 s, or frameshell.json
  editing.snapWindow; --snap-window 0.5-10 overrides); the output lists requested vs applied times.
  --no-snap uses the exact times. clip add snaps media in/out only with --snap.
  --snap-to beat|bar|marker (clip add, clip move, clip copy, clip trim, clip split, clip key, transition, marker add and set, cut)
  moves each time of the command to the nearest beat, bar start or marker (within 1 s) first; a cut or clip trim
  then lands exactly (no pause snapping, so --snap-window is refused with it). beat and bar are refused without a
  tempo, and on a LOW confidence grid (check beats show, correct edits in the beats file or measure again with --bpm).
  --ripple (clip add, clip trim) moves later clips on every video, audio and program track by the length added or
  removed, the inverse of cut: restore removed material without overlapping the next clip.
  --ripple-track <track> (repeatable) limits that to the clip's own track plus the named ones.
  Subtitle tracks (--follows a video, audio or program track) show the transcript words of that track's clips
  (a program track: of its group's angles and mics, at each one's offset): cuts
  update them, text corrections go in the transcript. --preset big-keyword (default: few large words, the
  spoken one highlighted) or plain; --position top, center or bottom. --entry fades the text in (chars, words as
  spoken, or the whole line); --keyword-color/--keyword-scale style the word captions set marks; --gap 12-15.5
  hides cues in that range (repeatable). Preview and export look the same.
  Negative values need =, e.g. --gain=-6.
  Times on the timeline clock (--at, --from, --to of cut, marker, transition, clip split and clip key; --start and
  --end of clip add, clip move, clip copy and clip trim; --from and --to of captions set and direct; --time of multicam
  reframe; --at, --from, --to of sound place and sound music's --at, --sections and --accents) are seconds or a
  marker id or label, with an optional offset:
  --at hook, --at hook+0.5, --from intro --to outro-1. The daemon turns the name into seconds before the change
  runs and the history records seconds. A label that looks like an offset (end-card) is tried whole first.
  beat:N and bar:N name a beat or a bar start counting from 1 in the music FILE (beat:1 = its first measured
  beat, bar:1 = its first downbeat; trimming the clip head does not renumber), with the same optional
  offset: --at bar:8, --from bar:2 --to bar:6, --start beat:17-0.1, --at beat:2.5 (halfway between beats 2 and 3).
  Past the measured part they continue at the tempo. With a pickup, bar:N is not beat:(meter*(N-1)+1). They need
  a tempo (tempo set) and are refused on a LOW confidence grid or with no beats file, like --snap-to beat|bar.
  music fit --end/--from take them too (bar:16 is read on the clip as it is before the fit).
  word:<text> is the start of a word the timeline plays, #n for the nth time it is said (from 1), with the same
  optional offset: --at word:over, --from word:this#2 --to word:idea+0.3, --at word:w_000012 (a transcript word id).
  Case, accents and punctuation are ignored and digits meet spelled numbers (word:20 finds "twenty"); words a cut
  removed do not count, so the same name means a later word after a cut. It needs current transcripts
  (transcribe); a clip with a stale one refuses it. The quotes-only form ("this#2") is not accepted: write word:.
  --group-clock times (multicam reframe --at, multicam paint) stay seconds.

History (per terminal session; mutations print their op and tx ids). The session is FRAMESHELL_SESSION (set in
app terminals), else generated per shell (sh-<pid>-<hash>): calls from one shell share it. Harnesses that start a
new shell per command should export FRAMESHELL_SESSION to group across commands. History names the agent CLI
the app detects in its terminal (agent:<label>:<session>); FRAMESHELL_AGENT=<label> names it yourself, empty = none.
  tx begin "<label>"           Group the following operations until commit/abort (else grouped until ~10 s idle).
                               Survives daemon restarts
  tx commit | tx abort         Keep, or undo, the open transaction's changes. Abort undoes every timeline or,
                               on any conflict, none (listing every conflict)
  history [--since <tx>]       Operations grouped by transaction; --since: only what came after <tx>
  history sound <tx|op>        Per track, where its sound changed and by how many dB, right before vs right after
  revert <tx|op>               Undo a transaction or one operation, as a new operation
`;

/** Timeline command words handled here. */
export const TIMELINE_COMMANDS = new Set(["timeline", "track", "captions", "clip", "chroma", "grade", "multicam", "shot", "direct", "duck", "cut", "cleanup", "music", "transition", "marker", "tempo", "letterbox", "tx", "history", "revert", "image"]);

/** Flags these commands read; declared once for `parseArgs`. */
export const TIMELINE_OPTIONS = {
  timeline: { type: "string" },
  // `final` and `yes` are `frame` flags too: one definition for the shared parser.
  final: { type: "boolean" },
  yes: { type: "boolean" },
  name: { type: "string", multiple: true },
  "mic-file": { type: "string", multiple: true },
  "mic-name": { type: "string", multiple: true },
  sound: { type: "string", multiple: true },
  mic: { type: "string" },
  offset: { type: "string" },
  "group-name": { type: "string" },
  into: { type: "string" },
  "clear-name": { type: "boolean" },
  follows: { type: "string" },
  preset: { type: "string" },
  position: { type: "string" },
  index: { type: "string" },
  force: { type: "boolean" },
  type: { type: "string" },
  source: { type: "string" },
  start: { type: "string" },
  end: { type: "string" },
  in: { type: "string" },
  out: { type: "string" },
  duration: { type: "string" },
  speed: { type: "string" },
  gain: { type: "string" },
  "audio-fade-in": { type: "string" },
  "audio-fade-out": { type: "string" },
  muted: { type: "boolean" },
  unmuted: { type: "boolean" },
  locked: { type: "boolean" },
  unlocked: { type: "boolean" },
  hidden: { type: "boolean" },
  shown: { type: "boolean" },
  behind: { type: "string" },
  x: { type: "string" },
  y: { type: "string" },
  scale: { type: "string" },
  opacity: { type: "string" },
  rotation: { type: "string" },
  props: { type: "string" },
  elements: { type: "string" },
  "clear-elements": { type: "boolean" },
  voice: { type: "boolean" },
  "voice-preset": { type: "string" },
  "audio-effects": { type: "string" },
  "clear-audio-effects": { type: "boolean" },
  glass: { type: "boolean" },
  "backdrop-blur": { type: "string" },
  "backdrop-saturate": { type: "string" },
  "backdrop-dim": { type: "string" },
  "clear-backdrop": { type: "boolean" },
  "chroma-key": { type: "string" },
  "chroma-tolerance": { type: "string" },
  "chroma-softness": { type: "string" },
  "chroma-spill": { type: "string" },
  "clear-chroma-key": { type: "boolean" },
  point: { type: "string" },
  "grade-exposure": { type: "string" },
  "grade-temperature": { type: "string" },
  "grade-tint": { type: "string" },
  "grade-contrast": { type: "string" },
  "grade-saturation": { type: "string" },
  "grade-lut": { type: "string" },
  "grade-lut-mix": { type: "string" },
  "grade-look": { type: "string" },
  "clear-grade": { type: "boolean" },
  "motion-blur": { type: "boolean" },
  "motion-blur-shutter": { type: "string" },
  "motion-blur-samples": { type: "string" },
  "motion-blur-blend": { type: "string" },
  "clear-motion-blur": { type: "boolean" },
  vignette: { type: "string" },
  "vignette-radius": { type: "string" },
  "vignette-softness": { type: "string" },
  "clear-vignette": { type: "boolean" },
  blend: { type: "string" },
  grain: { type: "string" },
  "grain-size": { type: "string" },
  "grain-seed": { type: "string" },
  "clear-grain": { type: "boolean" },
  "script-ref": { type: "string" },
  "clear-script-ref": { type: "boolean" },
  track: { type: "string", multiple: true },
  kind: { type: "string" },
  direction: { type: "string" },
  origin: { type: "string" },
  count: { type: "string" },
  prop: { type: "string" },
  ease: { type: "string" },
  value: { type: "string" },
  at: { type: "string" },
  samples: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  since: { type: "string" },
  "no-snap": { type: "boolean" },
  "snap-to": { type: "string" },
  clip: { type: "string" },
  bpm: { type: "string" },
  meter: { type: "string" },
  snap: { type: "boolean" },
  ripple: { type: "boolean" },
  "ripple-track": { type: "string", multiple: true },
  "snap-window": { type: "string" },
  "crop-left": { type: "string" },
  "crop-top": { type: "string" },
  "crop-right": { type: "string" },
  "crop-bottom": { type: "string" },
  "clear-crop": { type: "boolean" },
  speaker: { type: "string" },
  "clear-speaker": { type: "boolean" },
  layout: { type: "string" },
  angles: { type: "string" },
  corner: { type: "string" },
  screen: { type: "boolean" },
  "no-screen": { type: "boolean" },
  time: { type: "string" },
  remove: { type: "boolean" },
  clear: { type: "boolean" },
  speaking: { type: "boolean" },
  silent: { type: "boolean" },
  measured: { type: "boolean" },
  alone: { type: "boolean" },
  template: { type: "string" },
  rules: { type: "string" },
  "replace-human": { type: "boolean" },
  replace: { type: "boolean" },
  under: { type: "string", multiple: true },
  depth: { type: "string" },
  attack: { type: "string" },
  release: { type: "string" },
  threshold: { type: "string" },
  mask: { type: "string" },
  label: { type: "string" },
  color: { type: "string" },
  "clear-color": { type: "boolean" },
  text: { type: "string" },
  file: { type: "string" },
  entry: { type: "string" },
  "keyword-color": { type: "string" },
  "keyword-scale": { type: "string" },
  gap: { type: "string", multiple: true },
  "clear-gaps": { type: "boolean" },
  format: { type: "string" },
  reset: { type: "boolean" },
  look: { type: "string", multiple: true },
  "tile-width": { type: "string" },
  person: { type: "string" },
  anchor: { type: "string" },
  follow: { type: "string" },
  pointer: { type: "string" },
  pauses: { type: "string" },
  "no-pauses": { type: "boolean" },
  breath: { type: "string" },
  retakes: { type: "boolean" },
  "min-confidence": { type: "string" },
  skip: { type: "string", multiple: true },
  "dry-run": { type: "boolean" },
  keep: { type: "boolean" },
  hit: { type: "string" },
  drop: { type: "string", multiple: true },
  ending: { type: "string" },
  "end-on-bar": { type: "boolean" },
  lead: { type: "string" },
  hold: { type: "string" },
  fade: { type: "string" },
  build: { type: "string" },
  "build-from": { type: "string" },
  "build-to": { type: "string" },
  exact: { type: "boolean" },
  level: { type: "string" },
  loudness: { type: "string" },
  probes: { type: "string" },
  tolerance: { type: "string" },
  "max-shift": { type: "string" },
  trim: { type: "string" },
  tracks: { type: "string" },
} as const;

type Values = Record<string, string | boolean | string[] | undefined>;

/** Parsed timeline invocation: one daemon method and its params minus `cwd`. */
export interface TimelineInvocation {
  kind: "timeline";
  method: MethodName;
  params: Record<string, unknown>;
  /** False for `tx.*`: session-scoped, no project directory. */
  withCwd: boolean;
  /** `clip set --voice`: `audioEffects` is filled from the project's style (`sound.voice`) before the request. */
  voiceFromStyle?: boolean;
  /** `clip set --glass`: `backdrop` is filled from the project's style (`glass`) before the request; other `--backdrop-*` win. */
  glassFromStyle?: boolean;
  /** `clip set --chroma-key auto`: the screen's colour is read off the clip with `chroma.detect` before the request. */
  screenFromClip?: boolean;
}

/** Bad arguments; the message says which and how to fix. Exit code 2. */
export class UsageError extends Error {
  override readonly name = "UsageError";
}

/** Flags allowed per command besides `--json`/`--timeline`. */
const ALLOWED: Record<string, string[]> = {
  "timeline show": [],
  "track list": [],
  "track add": ["name", "follows", "index", "preset", "position", "entry", "keyword-color", "keyword-scale"],
  "track set": ["name", "clear-name", "index", "follows", "preset", "position", "entry", "keyword-color", "keyword-scale", "gap", "clear-gaps", "muted", "unmuted", "locked", "unlocked", "hidden", "shown", "behind", "format", "reset"],
  "captions set": ["text", "file", "from", "to", "replace"],
  "track remove": ["force"],
  "clip add": ["type", "source", "start", "in", "out", "duration", "speed", "gain", "muted", "audio-fade-in", "audio-fade-out", "x", "y", "scale", "opacity", "rotation", "crop-left", "crop-top", "crop-right", "crop-bottom", "props", "script-ref", "ripple", "ripple-track", "snap", "snap-window", "snap-to"],
  "clip move": ["start", "track", "snap-to"],
  "clip copy": ["start", "track", "ripple", "ripple-track", "snap-to"],
  "clip trim": ["in", "out", "start", "end", "ripple", "ripple-track", "no-snap", "snap-window", "snap-to"],
  "clip split": ["at", "snap-to"],
  "clip remove": [],
  "clip key": ["prop", "at", "value", "ease", "remove", "clear", "snap-to", "format"],
  "clip reframe": ["format", "person", "anchor"],
  "clip zoom": ["follow", "scale", "pointer"],
  "clip freeze": ["at", "duration"],
  "clip reverse": [],
  "clip stabilize": ["strength"],
  "clip verify": ["probes", "tolerance"],
  "clip text-fit": ["props", "at"],
  "chroma detect": ["at", "point"],
  "grade analyze": ["at", "from", "to", "samples"],
  "grade looks": [],
  "grade compare": ["look", "at", "out", "tile-width", "format"],
  "clip compare": ["look", "at", "out", "tile-width", "format", "final", "yes"],
  "clip set": [
    "speed",
    "ripple",
    "ripple-track",
    "gain",
    "muted",
    "unmuted",
    "audio-fade-in",
    "audio-fade-out",
    "x",
    "y",
    "scale",
    "opacity",
    "rotation",
    "crop-left",
    "crop-top",
    "crop-right",
    "crop-bottom",
    "clear-crop",
    "props",
    "elements",
    "clear-elements",
    "voice",
    "voice-preset",
    "audio-effects",
    "clear-audio-effects",
    "glass",
    "backdrop-blur",
    "backdrop-saturate",
    "backdrop-dim",
    "clear-backdrop",
    "chroma-key",
    "chroma-tolerance",
    "chroma-softness",
    "chroma-spill",
    "clear-chroma-key",
    "grade-exposure",
    "grade-temperature",
    "grade-tint",
    "grade-contrast",
    "grade-saturation",
    "grade-lut",
    "grade-lut-mix",
    "grade-look",
    "clear-grade",
    "motion-blur",
    "motion-blur-shutter",
    "motion-blur-samples",
    "motion-blur-blend",
    "clear-motion-blur",
    "vignette",
    "vignette-radius",
    "vignette-softness",
    "clear-vignette",
    "blend",
    "grain",
    "grain-size",
    "grain-seed",
    "clear-grain",
    "script-ref",
    "clear-script-ref",
    "format",
    "hidden",
    "shown",
    "reset",
  ],
  "transition set": ["at", "kind", "direction", "origin", "count", "duration", "track", "snap-to"],
  "transition remove": ["at", "track", "snap-to"],
  "marker add": ["at", "label", "color", "snap-to"],
  "marker set": ["at", "label", "color", "clear-color", "snap-to"],
  "marker remove": [],
  "marker list": [],
  "tempo set": ["clip", "bpm", "offset", "meter"],
  "tempo clear": [],
  "tempo show": [],
  "letterbox set": ["format"],
  "letterbox clear": ["format"],
  "multicam create": ["name", "group-name", "mic-file", "mic-name", "sound"],
  "multicam gallery": ["name", "group-name", "at", "into", "mic"],
  "multicam offset": [],
  "multicam angle": ["name", "crop-left", "crop-top", "crop-right", "crop-bottom", "clear-crop", "gain", "muted", "unmuted", "mic", "screen", "no-screen", "speaker", "clear-speaker"],
  "multicam mic": ["name", "offset", "gain", "muted", "unmuted"],
  "multicam reframe": ["time", "at", "x", "y", "remove", "clear"],
  "multicam faces": ["replace"],
  "multicam paint": ["from", "to", "speaking", "silent", "measured", "alone"],
  "shot set": ["layout", "angles", "corner"],
  "image cutout": ["mask"],
  "multicam turns": [],
  "direct ": ["template", "rules", "from", "to", "replace-human"],
  "duck ": ["under", "depth", "attack", "release", "threshold", "gap", "level"],
  cut: ["from", "to", "no-snap", "snap-window", "snap-to"],
  cleanup: ["pauses", "no-pauses", "breath", "retakes", "min-confidence", "skip", "dry-run"],
  "music fit": ["end", "from", "hit", "exact", "skip", "dry-run"],
  "music candidates": ["end", "from", "loudness", "dry-run"],
  "music pick": ["keep", "dry-run"],
  "music shape": ["drop", "ending", "end-on-bar", "lead", "depth", "hold", "release", "fade", "build", "build-from", "build-to", "clear", "dry-run"],
  "music grid": ["to", "max-shift", "trim", "tracks", "skip", "dry-run"],
  "tx begin": [],
  "tx commit": [],
  "tx abort": [],
  "history ": ["since"],
  "revert ": [],
};

/** Positional count per command: [min, max]. */
const ARITY: Record<string, [number, number]> = {
  "timeline show": [0, 0],
  "track list": [0, 0],
  "track add": [1, 1],
  "track set": [1, 1],
  "captions set": [1, 1],
  "track remove": [1, 1],
  "clip add": [1, 2],
  "clip move": [1, 1],
  "clip copy": [1, 1],
  "clip trim": [1, 1],
  "clip split": [1, 1],
  "clip remove": [1, 1],
  "clip key": [1, 1],
  "transition set": [0, 0],
  "transition remove": [0, 0],
  "marker add": [0, 0],
  "marker set": [1, 1],
  "marker remove": [1, 1],
  "marker list": [0, 0],
  "tempo set": [0, 0],
  "tempo clear": [0, 0],
  "tempo show": [0, 0],
  "letterbox set": [1, 1],
  "letterbox clear": [0, 0],
  "clip reframe": [1, 1],
  "clip zoom": [1, 1],
  "clip freeze": [1, 1],
  "clip reverse": [1, 1],
  "clip stabilize": [1, 1],
  "clip verify": [1, 1],
  "clip text-fit": [1, 1],
  "chroma detect": [1, 1],
  "grade analyze": [1, 1],
  "grade looks": [0, 0],
  "grade compare": [1, 1],
  "clip compare": [1, 1],
  "clip set": [1, 1],
  "multicam create": [2, Number.POSITIVE_INFINITY],
  "multicam gallery": [1, 1],
  "multicam offset": [3, 3],
  "multicam angle": [2, 2],
  "multicam mic": [2, 2],
  "multicam reframe": [2, 2],
  "multicam faces": [1, Number.POSITIVE_INFINITY],
  "multicam paint": [1, 2],
  "shot set": [1, 1],
  "image cutout": [1, 1],
  "multicam turns": [1, 1],
  "direct ": [1, 1],
  "duck ": [1, 1],
  cut: [0, Number.POSITIVE_INFINITY],
  cleanup: [0, 0],
  "music fit": [1, 1],
  "music candidates": [2, 7],
  "music pick": [1, 1],
  "music shape": [1, 1],
  "music grid": [0, 0],
  "tx begin": [1, 1],
  "tx commit": [0, 0],
  "tx abort": [0, 0],
  "history ": [0, 2],
  "revert ": [1, 1],
};

/**
 * Timeline commands (`clip add`, `cut`, `history`…) and the flags each
 * takes, `--timeline` included where it applies.
 */
export function timelineCommandFlags(): Map<string, string[]> {
  return new Map(
    Object.entries(ALLOWED).map(([command, flags]) => [command.trim(), command.startsWith("tx ") ? [...flags] : [...flags, "timeline"]]),
  );
}

/** `--look` keys and the `grade` field each sets; `lut` takes a path, the rest numbers. */
const LOOK_FIELDS: Record<string, string> = {
  exposure: "exposure",
  temperature: "temperature",
  tint: "tint",
  contrast: "contrast",
  saturation: "saturation",
  lut: "lut",
  "lut-mix": "lutMix",
  lutMix: "lutMix",
  look: "look",
};

/**
 * One `--look`: `[name:]field=value[,field=value...]`, e.g. `warm:temperature=0.25,saturation=1.1` or
 * `teal:lut=luts/teal.cube,lut-mix=0.6`. A bare built-in look name is a look by itself (`warm`), and `look=<name>`
 * starts a look from a built-in one (`mine:look=warm,saturation=1.1`); the daemon resolves the numbers.
 */
export function parseLook(raw: string): Record<string, string | number> {
  const bare = raw.trim();
  if (!/[=:]/.test(bare) && findLook(bare)) return { look: bare };
  const colon = raw.indexOf(":");
  const named = colon >= 0 && colon < raw.indexOf("=");
  const look: Record<string, string | number> = named ? { name: raw.slice(0, colon).trim() } : {};
  const body = named ? raw.slice(colon + 1) : raw;
  for (const pair of body.split(",")) {
    const [key = "", value, ...more] = pair.split("=").map((part) => part.trim());
    const field = LOOK_FIELDS[key];
    if (!field || value === undefined || value === "" || more.length > 0) {
      throw new UsageError(
        `--look: expected a built-in look (${lookNames.join(", ")}) or [name:]field=value[,field=value...] with fields look, exposure, temperature, tint, contrast, saturation, lut, lut-mix, e.g. warm:temperature=0.25,saturation=1.1; got "${raw}".`,
      );
    }
    if (field === "lut" || field === "look") {
      look[field] = value;
      continue;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) throw new UsageError(`--look: ${key} expects a number, got "${value}" in "${raw}".`);
    look[field] = number;
  }
  return look;
}

/** One look of `clip compare` as parsed. */
interface ClipLookArg {
  name?: string;
  source?: string;
  props?: Record<string, unknown>;
}

/**
 * One `clip compare --look`: `[name:]key=value[,key=value...]`, e.g. `dusk:scene=Dusk` or `close:camera=Close,scene=Dusk`.
 * Values are JSON when they parse (`3`, `true`, `null`), else text; `scene` and `camera` are always text (but `null`
 * drops the key); `source` is the look's source, every other key a prop.
 * A string starting with `{` is the whole look as JSON (`{"name":"x","props":{...}}`).
 */
export function parseClipLook(raw: string): ClipLookArg {
  const text = raw.trim();
  if (text.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as ClipLookArg;
    } catch {
      // Falls through to the usage error below.
    }
    throw new UsageError(`--look: expected a JSON object such as {"name":"dusk","props":{"scene":"Dusk"}}; got "${raw}".`);
  }
  const colon = text.indexOf(":");
  const named = colon >= 0 && colon < text.indexOf("=");
  const look: ClipLookArg = named ? { name: text.slice(0, colon).trim() } : {};
  for (const pair of (named ? text.slice(colon + 1) : text).split(",")) {
    const at = pair.indexOf("=");
    const key = at < 0 ? "" : pair.slice(0, at).trim();
    const value = at < 0 ? "" : pair.slice(at + 1).trim();
    if (key === "" || value === "") {
      throw new UsageError(`--look: expected [name:]key=value[,key=value...] (source=<path> or a prop), e.g. dusk:scene=Dusk; got "${raw}".`);
    }
    if (key === "source") {
      look.source = value;
      continue;
    }
    look.props = { ...look.props, [key]: NAME_PROPS.has(key) && value !== "null" ? value : jsonOrText(value) };
  }
  return look;
}

/** Props that name something (a Blender scene or camera): `scene=2024` is the scene called "2024", not a number. */
const NAME_PROPS = new Set(["scene", "camera"]);

/** `text` as JSON when it parses (number, boolean, null, object), else as it is. */
function jsonOrText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A picture aspect as typed: `2.39`, `2.39:1`, `4:3` or `4/3`; width / height, greater than 0. */
function aspectOf(raw: string): number {
  const aspect = parseAspect(raw);
  if (aspect === null) throw new UsageError(`letterbox set: expected an aspect such as 2.39, 1.85 or 4:3, got "${raw}".`);
  return aspect;
}

/**
 * Parse `timeline|track|clip|cut …`. Returns null for an unknown
 * subcommand; throws {@link UsageError} for bad flags or values.
 */
export function parseTimelineCommand(positionals: string[], values: Values): TimelineInvocation | null {
  const [group, ...rest] = positionals;
  // `history`, `revert`, `direct` and `duck` take no subcommand: key them as "<group> " so ALLOWED/ARITY stay one table.
  const flat = group === "cut" || group === "cleanup" || group === "history" || group === "revert" || group === "direct" || group === "duck";
  const command = group === "cut" || group === "cleanup" ? group : flat ? `${group} ` : `${group} ${rest[0] ?? ""}`;
  const args = flat ? rest : rest.slice(1);
  const allowed = ALLOWED[command];
  const arity = ARITY[command];
  if (!allowed || !arity) return null;
  if (args.length < arity[0] || args.length > arity[1]) {
    throw new UsageError(`\`frameshell ${command.trim()}\` takes ${arity[0] === arity[1] ? arity[0] : `${arity[0]}+`} argument(s), got ${args.length}.`);
  }
  const given = Object.keys(TIMELINE_OPTIONS).filter((flag) => values[flag] !== undefined && values[flag] !== false && flag !== "timeline");
  const extra = given.filter((flag) => !allowed.includes(flag));
  if (extra.length > 0) {
    throw new UsageError(`\`frameshell ${command.trim()}\` does not take ${extra.map((f) => `--${f}`).join(", ")}.`);
  }
  if (group === "tx") {
    if (values["timeline"] !== undefined) throw new UsageError("`frameshell tx` spans every timeline; it does not take --timeline.");
    const method = `tx.${rest[0]}` as "tx.begin" | "tx.commit" | "tx.abort";
    return { kind: "timeline", method, params: method === "tx.begin" ? { label: args[0] } : {}, withCwd: method === "tx.begin" };
  }
  if (command === "grade looks") {
    if (values["timeline"] !== undefined) throw new UsageError("`frameshell grade looks` lists a fixed table; it does not take --timeline.");
    return { kind: "timeline", method: "grade.looks", params: {}, withCwd: false };
  }
  const num = (flag: string): number | undefined => {
    const raw = values[flag];
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (typeof raw !== "string" || raw.trim() === "" || !Number.isFinite(value)) {
      throw new UsageError(`--${flag}: expected a number, got "${String(raw)}".`);
    }
    return value;
  };
  const str = (flag: string) => values[flag] as string | undefined;
  /** A rectangle in fractions of the frame: four numbers `x0,y0,x1,y1`. */
  const frameRect = (flag: string): number[] | undefined => {
    const raw = str(flag);
    if (raw === undefined) return undefined;
    const parts = raw.split(",").map((part) => Number(part.trim()));
    if (parts.length !== 4 || raw.split(",").some((part) => part.trim() === "") || parts.some((part) => !Number.isFinite(part))) {
      throw new UsageError(`--${flag}: expected x0,y0,x1,y1 in fractions of the frame, e.g. 0.6,0.2,0.8,0.4, got "${raw}".`);
    }
    return parts;
  };
  /** A time flag: seconds as a number, else the text (a marker id or label, `beat:N`, `bar:N` or `word:<text>`, optionally `+s` or `-s`) for the daemon to resolve. */
  const when = (flag: string): number | string | undefined => {
    const raw = values[flag];
    if (raw === undefined) return undefined;
    if (typeof raw !== "string" || raw.trim() === "") throw new UsageError(`--${flag}: expected seconds, a marker id or label, beat:N / bar:N or word:<text>, got "${String(raw)}".`);
    return timeRefOf(raw);
  };
  /** One time given as text: seconds as a number, else the name for the daemon to resolve. */
  const whenOf = (raw: string, flag: string): number | string => {
    if (raw.trim() === "") throw new UsageError(`--${flag}: expected seconds, a marker id or label, beat:N / bar:N or word:<text>, got "${raw}".`);
    return timeRefOf(raw);
  };
  const list = (flag: string): string[] | undefined => {
    const raw = values[flag];
    return raw === undefined ? undefined : ([] as string[]).concat(raw as string | string[]);
  };
  const seconds = (raw: string, what: string): number => {
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(value)) throw new UsageError(`${what}: expected a number, got "${raw}".`);
    return value;
  };
  const json = (flag: string): Record<string, unknown> | undefined => {
    const raw = str(flag);
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Reported below.
    }
    throw new UsageError(`--${flag}: expected a JSON object, e.g. '{"title":"Hola"}'.`);
  };
  const jsonList = (flag: string): unknown[] | undefined => {
    const raw = str(flag);
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Reported below.
    }
    throw new UsageError(`--${flag}: expected a JSON array, e.g. '[{"kind":"highpass","frequency":85}]'.`);
  };
  const transform = () => {
    const sides = { left: num("crop-left"), top: num("crop-top"), right: num("crop-right"), bottom: num("crop-bottom") };
    const cropped = Object.values(sides).some((v) => v !== undefined);
    if (cropped && values["clear-crop"] === true) throw new UsageError("Pass --crop-left, --crop-top, --crop-right and --crop-bottom, or --clear-crop, not both.");
    const crop = cropped ? Object.fromEntries(Object.entries(sides).filter(([, v]) => v !== undefined)) : values["clear-crop"] === true ? {} : undefined;
    const t = { x: num("x"), y: num("y"), scale: num("scale"), opacity: num("opacity"), rotation: num("rotation"), crop };
    return Object.values(t).some((v) => v !== undefined) ? t : undefined;
  };
  const style = () => {
    const color = str("keyword-color");
    const s = {
      preset: str("preset"),
      position: str("position"),
      entry: str("entry"),
      keywordColor: color === "none" ? null : color,
      keywordScale: num("keyword-scale"),
    };
    return Object.values(s).some((v) => v !== undefined) ? s : undefined;
  };
  const gaps = () => {
    if (values["clear-gaps"] === true && values["gap"] !== undefined) throw new UsageError("Pass --gap or --clear-gaps, not both.");
    if (values["clear-gaps"] === true) return [];
    return list("gap")?.map((range) => {
      const match = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(range);
      if (!match) throw new UsageError(`--gap: expected from-to in seconds, e.g. 12-15.5, got "${range}".`);
      return { from: Number(match[1]), to: Number(match[2]) };
    });
  };
  /** `--snap-to beat|bar|marker` as the `snapTo` param. */
  const snapTo = (): { snapTo: string | undefined } => {
    const kind = str("snap-to");
    if (kind !== undefined && kind !== "beat" && kind !== "bar" && kind !== "marker") throw new UsageError(`--snap-to: expected beat, bar or marker, got "${kind}".`);
    if (kind !== undefined && values["snap-window"] !== undefined && (command === "cut" || command === "clip trim")) {
      throw new UsageError("--snap-window does nothing with --snap-to: the time lands exactly on the beat, bar or marker.");
    }
    return { snapTo: kind };
  };
  const snap = () => {
    if (values["no-snap"] === true && values["snap-window"] !== undefined) throw new UsageError("Pass --no-snap or --snap-window, not both.");
    return { snap: values["no-snap"] === true ? false : undefined, snapWindow: num("snap-window") };
  };
  /** `--format <id>` and `--reset` of `clip set`, `clip key` and `track set` (ADR 0027 overrides), as `format` / `reset`. */
  const inFormat = () => {
    if (values["reset"] === true && str("format") === undefined) throw new UsageError("--reset drops a format's override: pass --format <id> too.");
    return { format: str("format"), reset: values["reset"] === true ? true : undefined };
  };
  /** `--ripple` and its `--ripple-track` scope, as `ripple` / `rippleTracks` params. */
  const ripple = () => {
    const tracks = values["ripple-track"] as string[] | undefined;
    if (tracks !== undefined && values["ripple"] !== true) throw new UsageError("--ripple-track needs --ripple.");
    return { ripple: values["ripple"] === true ? true : undefined, rippleTracks: tracks };
  };
  const tracks = values["track"] as string[] | undefined;
  const params: Record<string, unknown> = { timeline: str("timeline") };
  let method: MethodName;
  switch (command) {
    case "timeline show":
      method = "timeline.show";
      break;
    case "track list":
      method = "track.list";
      break;
    case "track add": {
      method = "track.add";
      const index = num("index");
      if (index !== undefined && (!Number.isInteger(index) || index < 0)) throw new UsageError("--index: expected an integer >= 0.");
      Object.assign(params, { kind: args[0], name: str("name"), follows: str("follows"), index, style: style() });
      break;
    }
    case "track set": {
      method = "track.set";
      if (str("name") !== undefined && values["clear-name"] === true) throw new UsageError("Pass --name or --clear-name, not both.");
      const index = num("index");
      if (index !== undefined && (!Number.isInteger(index) || index < 0)) throw new UsageError("--index: expected an integer >= 0.");
      if (values["muted"] === true && values["unmuted"] === true) throw new UsageError("Pass --muted or --unmuted, not both.");
      if (values["hidden"] === true && values["shown"] === true) throw new UsageError("Pass --hidden or --shown, not both.");
      if (values["locked"] === true && values["unlocked"] === true) throw new UsageError("Pass --locked or --unlocked, not both.");
      Object.assign(params, {
        track: args[0],
        name: values["clear-name"] === true ? null : str("name"),
        index,
        follows: str("follows"),
        style: style(),
        gaps: gaps(),
        muted: values["muted"] === true ? true : values["unmuted"] === true ? false : undefined,
        locked: values["locked"] === true ? true : values["unlocked"] === true ? false : undefined,
        hidden: values["hidden"] === true ? true : values["shown"] === true ? false : undefined,
        behind: str("behind") === "none" ? null : str("behind"),
        ...inFormat(),
      });
      break;
    }
    case "captions set":
      method = "captions.set";
      if (str("text") !== undefined && str("file") !== undefined) throw new UsageError("Pass --text or --file, not both.");
      if (str("text") === undefined && str("file") === undefined && values["replace"] !== true) {
        throw new UsageError("`frameshell captions set` needs --text <captions> or --file <path> (or --replace alone to clear the phrases).");
      }
      Object.assign(params, { track: args[0], text: str("text"), file: str("file"), from: when("from"), to: when("to"), replace: values["replace"] === true ? true : undefined });
      break;
    case "track remove":
      method = "track.remove";
      Object.assign(params, { track: args[0], force: values["force"] === true });
      break;
    case "clip add":
      method = "clip.add";
      Object.assign(params, {
        track: args[0],
        asset: args[1],
        type: str("type"),
        source: str("source"),
        start: when("start"),
        in: num("in"),
        out: num("out"),
        duration: num("duration"),
        speed: num("speed"),
        gain: num("gain"),
        muted: values["muted"] === true ? true : undefined,
        audioFadeInMs: num("audio-fade-in"),
        audioFadeOutMs: num("audio-fade-out"),
        transform: transform(),
        props: json("props"),
        scriptRef: str("script-ref"),
        ...ripple(),
        snap: values["snap"] === true ? true : undefined,
        snapWindow: num("snap-window"),
        ...snapTo(),
      });
      break;
    case "clip move":
      method = "clip.move";
      if ((tracks?.length ?? 0) > 1) throw new UsageError("--track: clip move takes one track.");
      Object.assign(params, { clip: args[0], start: when("start"), track: tracks?.[0], ...snapTo() });
      break;
    case "clip copy":
      method = "clip.copy";
      if ((tracks?.length ?? 0) > 1) throw new UsageError("--track: clip copy takes one track.");
      Object.assign(params, { clip: args[0], start: when("start"), track: tracks?.[0], ...ripple(), ...snapTo() });
      break;
    case "clip trim":
      method = "clip.trim";
      Object.assign(params, { clip: args[0], in: num("in"), out: num("out"), start: when("start"), end: when("end"), ...snap(), ...ripple(), ...snapTo() });
      break;
    case "clip split":
      method = "clip.split";
      if (values["at"] === undefined) throw new UsageError("`frameshell clip split <clip>` needs --at <seconds|marker>.");
      Object.assign(params, { clip: args[0], at: when("at"), ...snapTo() });
      break;
    case "clip remove":
      method = "clip.remove";
      params["clip"] = args[0];
      break;
    case "clip key": {
      method = "clip.key";
      if (str("prop") === undefined) throw new UsageError("`frameshell clip key <clip>` needs --prop x, y, scale, opacity or gain.");
      if (values["clear"] === true) {
        const other = ["at", "value", "ease", "remove"].find((flag) => values[flag] !== undefined);
        if (other) throw new UsageError(`--clear removes every key: pass it without --${other}.`);
      } else if (values["at"] === undefined) {
        throw new UsageError("Pass the key time --at <timeline seconds>, or --clear.");
      } else if (values["remove"] === true && (values["value"] !== undefined || values["ease"] !== undefined)) {
        throw new UsageError("--remove deletes the key: pass it without --value or --ease.");
      }
      Object.assign(params, {
        clip: args[0],
        prop: str("prop"),
        time: when("at"),
        value: num("value"),
        ease: str("ease"),
        remove: values["remove"] === true ? true : undefined,
        clear: values["clear"] === true ? true : undefined,
        format: str("format"),
        ...snapTo(),
      });
      break;
    }
    case "transition set":
    case "transition remove": {
      method = command === "transition set" ? "transition.set" : "transition.remove";
      if (values["at"] === undefined) throw new UsageError(`\`frameshell ${command}\` needs --at <seconds|marker>, a clip edge.`);
      Object.assign(params, { at: when("at"), tracks, ...snapTo() });
      if (method === "transition.set") {
        Object.assign(params, { kind: str("kind"), direction: str("direction"), origin: frameRect("origin"), count: num("count"), duration: num("duration") });
      }
      break;
    }
    case "marker add":
      method = "marker.add";
      if (values["at"] === undefined || str("label") === undefined) throw new UsageError("`frameshell marker add` needs --at <seconds|marker> and --label <label>.");
      Object.assign(params, { at: when("at"), label: str("label"), color: str("color"), ...snapTo() });
      break;
    case "marker set":
      method = "marker.set";
      if (str("color") !== undefined && values["clear-color"] === true) throw new UsageError("Pass --color or --clear-color, not both.");
      Object.assign(params, { marker: args[0], at: when("at"), label: str("label"), color: values["clear-color"] === true ? null : str("color"), ...snapTo() });
      break;
    case "marker remove":
      method = "marker.remove";
      params["marker"] = args[0];
      break;
    case "marker list":
      method = "marker.list";
      break;
    case "tempo set":
      method = "tempo.set";
      if (str("clip") === undefined && str("bpm") === undefined) throw new UsageError("`frameshell tempo set` needs --clip <music clip> or --bpm <n>.");
      if (str("bpm") === undefined && (str("offset") !== undefined || str("meter") !== undefined)) throw new UsageError("--offset and --meter belong to a nominal grid: pass --bpm too.");
      Object.assign(params, { clip: str("clip"), bpm: num("bpm"), offset: num("offset"), meter: num("meter") });
      break;
    case "tempo clear":
      method = "tempo.set";
      params["clear"] = true;
      break;
    case "tempo show":
      method = "tempo.show";
      break;
    case "letterbox set":
      method = "letterbox.set";
      params["aspect"] = aspectOf(args[0]!);
      if (str("format") !== undefined) params["format"] = str("format");
      break;
    case "letterbox clear":
      method = "letterbox.set";
      params["clear"] = true;
      if (str("format") !== undefined) params["format"] = str("format");
      break;
    case "clip set": {
      method = "clip.set";
      if (values["muted"] === true && values["unmuted"] === true) throw new UsageError("Pass --muted or --unmuted, not both.");
      if (values["hidden"] === true && values["shown"] === true) throw new UsageError("Pass --hidden or --shown, not both.");
      if (str("script-ref") !== undefined && values["clear-script-ref"] === true) {
        throw new UsageError("Pass --script-ref or --clear-script-ref, not both.");
      }
      if (str("elements") !== undefined && values["clear-elements"] === true) {
        throw new UsageError("Pass --elements or --clear-elements, not both.");
      }
      const effectFlags = [values["voice"] === true, str("voice-preset") !== undefined, str("audio-effects") !== undefined, values["clear-audio-effects"] === true].filter(Boolean);
      if (effectFlags.length > 1) throw new UsageError("Pass one of --voice, --voice-preset, --audio-effects or --clear-audio-effects.");
      const presetName = str("voice-preset");
      const preset = presetName === undefined ? undefined : voicePreset(presetName);
      if (preset === null) throw new UsageError(`--voice-preset: no preset "${presetName}"; one of ${VOICE_PRESET_NAMES.join(", ")}.`);
      const backdropFlags = (["backdrop-blur", "backdrop-saturate", "backdrop-dim"] as const).filter((flag) => str(flag) !== undefined);
      if (values["clear-backdrop"] === true && (values["glass"] === true || backdropFlags.length > 0)) {
        throw new UsageError("Pass --clear-backdrop alone, without --glass or --backdrop-*.");
      }
      const backdrop =
        values["clear-backdrop"] === true
          ? null
          : backdropFlags.length > 0
            ? { blur: num("backdrop-blur"), saturate: num("backdrop-saturate"), dim: num("backdrop-dim") }
            : undefined;
      const chromaFlags = (["chroma-key", "chroma-tolerance", "chroma-softness", "chroma-spill"] as const).filter((flag) => str(flag) !== undefined);
      if (values["clear-chroma-key"] === true && chromaFlags.length > 0) throw new UsageError("Pass --clear-chroma-key alone, without --chroma-*.");
      const screen = str("chroma-key");
      if (screen !== undefined && screen !== "auto" && !/^#[0-9a-f]{6}$/i.test(screen)) throw new UsageError(`--chroma-key: expected #rrggbb or auto, got "${screen}".`);
      const chromaKey =
        values["clear-chroma-key"] === true
          ? null
          : chromaFlags.length > 0
            ? { color: screen === "auto" ? undefined : screen, tolerance: num("chroma-tolerance"), softness: num("chroma-softness"), spill: num("chroma-spill") }
            : undefined;
      const gradeFlags = (["grade-look", "grade-exposure", "grade-temperature", "grade-tint", "grade-contrast", "grade-saturation", "grade-lut", "grade-lut-mix"] as const).filter(
        (flag) => str(flag) !== undefined,
      );
      if (values["clear-grade"] === true && gradeFlags.length > 0) throw new UsageError("Pass --clear-grade alone, without --grade-*.");
      const lut = str("grade-lut");
      // A built-in look is copied into the clip's own numbers, like --glass copies the style; the explicit flags win over it.
      const lookName = str("grade-look");
      const look = lookName === undefined ? {} : lookGrade(lookName);
      if (!look) throw new UsageError(`--grade-look: no built-in look "${lookName}"; one of ${lookNames.join(", ")} (frameshell grade looks lists them).`);
      const explicit = {
        exposure: num("grade-exposure"),
        temperature: num("grade-temperature"),
        tint: num("grade-tint"),
        contrast: num("grade-contrast"),
        saturation: num("grade-saturation"),
        lut: lut === "none" ? null : lut,
        lutMix: num("grade-lut-mix"),
      };
      const grade =
        values["clear-grade"] === true
          ? null
          : gradeFlags.length > 0
            ? { ...look, ...Object.fromEntries(Object.entries(explicit).filter(([, value]) => value !== undefined)) }
            : undefined;
      const blurFlags = (["motion-blur-shutter", "motion-blur-samples", "motion-blur-blend"] as const).filter((flag) => str(flag) !== undefined);
      if (values["clear-motion-blur"] === true && (values["motion-blur"] === true || blurFlags.length > 0)) {
        throw new UsageError("Pass --clear-motion-blur alone, without --motion-blur or --motion-blur-*.");
      }
      const blend = str("motion-blur-blend");
      if (blend !== undefined && blend !== "linear" && blend !== "srgb") throw new UsageError("--motion-blur-blend: expected linear or srgb.");
      const motionBlur =
        values["clear-motion-blur"] === true
          ? null
          : values["motion-blur"] === true || blurFlags.length > 0
            ? { shutter: num("motion-blur-shutter"), samples: num("motion-blur-samples"), blend }
            : undefined;
      const vignetteFlags = (["vignette", "vignette-radius", "vignette-softness"] as const).filter((flag) => str(flag) !== undefined);
      if (values["clear-vignette"] === true && vignetteFlags.length > 0) throw new UsageError("Pass --clear-vignette alone, without --vignette or --vignette-*.");
      const vignette =
        values["clear-vignette"] === true
          ? null
          : vignetteFlags.length > 0
            ? { strength: num("vignette"), radius: num("vignette-radius"), softness: num("vignette-softness") }
            : undefined;
      const grainFlags = (["grain", "grain-size", "grain-seed"] as const).filter((flag) => str(flag) !== undefined);
      if (values["clear-grain"] === true && grainFlags.length > 0) throw new UsageError("Pass --clear-grain alone, without --grain or --grain-*.");
      const grain =
        values["clear-grain"] === true ? null : grainFlags.length > 0 ? { amount: num("grain"), size: num("grain-size"), seed: num("grain-seed") } : undefined;
      Object.assign(params, {
        clip: args[0],
        speed: num("speed"),
        ...ripple(),
        gain: num("gain"),
        muted: values["muted"] === true ? true : values["unmuted"] === true ? false : undefined,
        audioFadeInMs: num("audio-fade-in"),
        audioFadeOutMs: num("audio-fade-out"),
        audioEffects:
          values["voice"] === true ? undefined : preset ?? (values["clear-audio-effects"] === true ? null : jsonList("audio-effects")),
        backdrop,
        chromaKey,
        grade,
        motionBlur,
        vignette,
        grain,
        blend: str("blend"),
        transform: transform(),
        props: json("props"),
        elements: values["clear-elements"] === true ? null : json("elements"),
        scriptRef: values["clear-script-ref"] === true ? null : str("script-ref"),
        hidden: values["hidden"] === true ? true : values["shown"] === true ? false : undefined,
        ...inFormat(),
      });
      break;
    }
    case "multicam create": {
      method = "multicam.create";
      const names = list("name");
      if (names !== undefined && names.length !== args.length) {
        throw new UsageError(`--name: give one per file (${args.length}), in the same order as the files, got ${names.length}.`);
      }
      const micNames = list("mic-name");
      const micFiles = list("mic-file");
      if (micNames !== undefined && micNames.length !== (micFiles?.length ?? 0)) {
        throw new UsageError(`--mic-name: give one per --mic-file (${micFiles?.length ?? 0}), in the same order, got ${micNames.length}.`);
      }
      Object.assign(params, { assets: args, names, mics: micFiles, micNames, soundOf: list("sound"), name: str("group-name") });
      break;
    }
    case "multicam gallery":
      method = "multicam.gallery";
      if (str("mic") !== undefined && str("into") === undefined) throw new UsageError("--mic: only with --into <group>.");
      Object.assign(params, {
        asset: args[0],
        names: list("name"),
        name: str("group-name"),
        at: num("at"),
        group: str("into"),
        mic: str("mic") === "none" ? null : str("mic"),
      });
      break;
    case "multicam offset":
      method = "multicam.offset";
      Object.assign(params, { group: args[0], angle: args[1], offset: seconds(args[2]!, "<seconds>") });
      break;
    case "multicam angle": {
      method = "multicam.angle";
      if (values["muted"] === true && values["unmuted"] === true) throw new UsageError("Pass --muted or --unmuted, not both.");
      const sides = { left: num("crop-left"), top: num("crop-top"), right: num("crop-right"), bottom: num("crop-bottom") };
      const cropped = Object.values(sides).some((value) => value !== undefined);
      if (cropped && values["clear-crop"] === true) throw new UsageError("Pass --crop-<side> or --clear-crop, not both.");
      if (str("speaker") !== undefined && values["clear-speaker"] === true) throw new UsageError("Pass --speaker or --clear-speaker, not both.");
      if (values["screen"] === true && values["no-screen"] === true) throw new UsageError("Pass --screen or --no-screen, not both.");
      Object.assign(params, {
        group: args[0],
        angle: args[1],
        name: str("name"),
        crop: values["clear-crop"] === true ? null : cropped ? sides : undefined,
        gain: num("gain"),
        muted: values["muted"] === true ? true : values["unmuted"] === true ? false : undefined,
        speaker: values["clear-speaker"] === true ? null : str("speaker"),
        mic: str("mic"),
        screen: values["screen"] === true ? true : values["no-screen"] === true ? false : undefined,
      });
      break;
    }
    case "multicam mic": {
      method = "multicam.mic";
      if (values["muted"] === true && values["unmuted"] === true) throw new UsageError("Pass --muted or --unmuted, not both.");
      const offset = str("offset");
      Object.assign(params, {
        group: args[0],
        mic: args[1],
        name: str("name"),
        offset: offset === undefined ? undefined : seconds(offset, "--offset"),
        gain: num("gain"),
        muted: values["muted"] === true ? true : values["unmuted"] === true ? false : undefined,
      });
      break;
    }
    case "multicam reframe": {
      method = "multicam.reframe";
      const at = str("at");
      const time = str("time");
      if (values["clear"] === true) {
        const other = ["time", "at", "x", "y", "remove"].find((flag) => values[flag] !== undefined);
        if (other) throw new UsageError(`--clear removes every key: pass it without --${other}.`);
      } else if ((at === undefined) === (time === undefined)) {
        throw new UsageError("Pass the key time: --time <timeline seconds, a marker or beat:N / bar:N> or --at <group seconds>, one of them (or --clear).");
      } else if (values["remove"] === true && (values["x"] !== undefined || values["y"] !== undefined)) {
        throw new UsageError("--remove deletes the key: pass it without --x or --y.");
      } else if (values["remove"] !== true && values["x"] === undefined && values["y"] === undefined) {
        throw new UsageError("Pass --x and/or --y (fractions of the picture, 0 to 1), --remove or --clear.");
      }
      Object.assign(params, {
        group: args[0],
        angle: args[1],
        at: at === undefined ? undefined : seconds(at, "--at"),
        time: time === undefined ? undefined : whenOf(time, "time"),
        x: num("x"),
        y: num("y"),
        remove: values["remove"] === true ? true : undefined,
        clear: values["clear"] === true ? true : undefined,
      });
      break;
    }
    case "multicam faces":
      method = "multicam.faces";
      Object.assign(params, {
        group: args[0],
        angles: args.length > 1 ? args.slice(1) : undefined,
        replace: values["replace"] === true ? true : undefined,
      });
      break;
    case "multicam paint": {
      method = "multicam.paint";
      const kinds = ["speaking", "silent", "measured"].filter((flag) => values[flag] === true);
      if (kinds.length !== 1) throw new UsageError("Pass one of --speaking, --silent or --measured.");
      if (values["alone"] === true && values["speaking"] !== true) throw new UsageError("--alone goes with --speaking.");
      if (args.length === 1 && values["measured"] !== true) throw new UsageError("Name the angle: multicam paint <group> <angle> …");
      if (values["from"] === undefined || values["to"] === undefined) throw new UsageError("Pass --from <group seconds> and --to <group seconds>.");
      Object.assign(params, {
        group: args[0],
        angle: args[1],
        start: num("from"),
        end: num("to"),
        speaking: values["speaking"] === true ? true : values["silent"] === true ? false : null,
        alone: values["alone"] === true ? true : undefined,
      });
      break;
    }
    case "shot set": {
      method = "shot.set";
      const angles = str("angles")
        ?.split(",")
        .map((angle) => angle.trim())
        .filter((angle) => angle !== "");
      if (angles !== undefined && angles.length === 0) throw new UsageError("--angles: give angle ids separated by commas, e.g. --angles ana,ben.");
      Object.assign(params, { clip: args[0], shot: str("layout"), angles, corner: str("corner") });
      break;
    }
    case "clip reframe":
      method = "clip.reframe";
      if (str("person") !== undefined && str("anchor") !== undefined) throw new UsageError("Pass --person or --anchor, not both: they are two ways to place the picture.");
      Object.assign(params, { clip: args[0], format: str("format"), person: str("person"), anchor: num("anchor") });
      break;
    case "clip freeze":
      method = "clip.freeze";
      if (num("at") === undefined) throw new UsageError("`frameshell clip freeze` needs --at <seconds>: the timeline time of the frame to hold.");
      Object.assign(params, { clip: args[0], at: num("at"), duration: num("duration") });
      break;
    case "clip reverse":
      method = "clip.reverse";
      params["clip"] = args[0];
      break;
    case "clip stabilize":
      method = "clip.stabilize";
      Object.assign(params, { clip: args[0], strength: str("strength") });
      break;
    case "clip zoom": {
      method = "clip.zoom";
      const follow = str("follow");
      if (follow !== "pointer") throw new UsageError("--follow: expected pointer (the mouse pointer Shoot recorded with the screen).");
      const scale = num("scale");
      if (scale !== undefined && (scale < 1.1 || scale > 4)) throw new UsageError("--scale: expected a factor from 1.1 to 4.");
      Object.assign(params, { clip: args[0], follow, scale, pointer: str("pointer") });
      break;
    }
    case "clip verify": {
      method = "clip.verify";
      const probes = num("probes");
      if (probes !== undefined && (!Number.isInteger(probes) || probes < 2 || probes > 48)) throw new UsageError("--probes: expected a whole number from 2 to 48.");
      const tolerance = num("tolerance");
      if (tolerance !== undefined && (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255)) throw new UsageError("--tolerance: expected a whole number from 0 to 255.");
      Object.assign(params, { clip: args[0], probes, tolerance });
      break;
    }
    case "clip text-fit": {
      method = "clip.textFit";
      const at = list("at")?.flatMap((raw) => raw.split(",")).map((raw) => {
        const value = Number(raw);
        if (raw.trim() === "" || !Number.isFinite(value) || value < 0) throw new UsageError(`--at: expected composition seconds such as 2.5,3; got "${raw}".`);
        return value;
      });
      if (at !== undefined && (at.length < 1 || at.length > 12)) throw new UsageError(`--at: 1 to 12 times, got ${at.length}.`);
      Object.assign(params, { clip: args[0], props: json("props"), at });
      break;
    }
    case "chroma detect": {
      method = "chroma.detect";
      const point = str("point");
      const [x, y, ...rest] = point === undefined ? [] : point.split(",").map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
      if (point !== undefined && (rest.length > 0 || ![x, y].every((value) => value !== undefined && value >= 0 && value <= 1))) {
        throw new UsageError(`--point: expected x,y as fractions of the frame from 0 to 1, e.g. 0.1,0.2; got "${point}".`);
      }
      Object.assign(params, { clip: args[0], at: num("at"), x, y });
      break;
    }
    case "grade analyze": {
      method = "grade.analyze";
      const samples = num("samples");
      if (samples !== undefined && (!Number.isInteger(samples) || samples < 1 || samples > 32)) throw new UsageError("--samples: expected a whole number from 1 to 32.");
      if (num("at") !== undefined && (num("from") !== undefined || num("to") !== undefined)) throw new UsageError("--at measures one frame, --from and --to a range: give one.");
      Object.assign(params, { clip: args[0], at: num("at"), from: num("from"), to: num("to"), samples });
      break;
    }
    case "grade compare": {
      method = "grade.compare";
      const looks = (list("look") ?? []).map(parseLook);
      if (looks.length === 0) throw new UsageError("`frameshell grade compare` needs at least one --look, e.g. --look warm:temperature=0.25,saturation=1.1.");
      if (looks.length > 16) throw new UsageError(`--look: at most 16 looks, got ${looks.length}.`);
      const tileWidth = num("tile-width");
      if (tileWidth !== undefined && (!Number.isInteger(tileWidth) || tileWidth < 160 || tileWidth > 960)) throw new UsageError("--tile-width: expected a whole number of px from 160 to 960.");
      Object.assign(params, { clip: args[0], looks, at: num("at"), out: str("out"), tileWidth, projectFormat: str("format") });
      break;
    }
    case "clip compare": {
      method = "clip.compare";
      const looks = (list("look") ?? []).map(parseClipLook);
      if (looks.length === 0) throw new UsageError("`frameshell clip compare` needs at least one --look, e.g. --look dusk:scene=Dusk.");
      if (looks.length > 11) throw new UsageError(`--look: at most 11 looks, got ${looks.length}.`);
      const tileWidth = num("tile-width");
      if (tileWidth !== undefined && (!Number.isInteger(tileWidth) || tileWidth < 160 || tileWidth > 960)) throw new UsageError("--tile-width: expected a whole number of px from 160 to 960.");
      if (values["yes"] === true && values["final"] !== true) throw new UsageError("`frameshell clip compare` takes --yes only with --final: it agrees to wait for final renders.");
      Object.assign(params, {
        clip: args[0],
        looks,
        at: num("at"),
        out: str("out"),
        tileWidth,
        projectFormat: str("format"),
        ...(values["final"] === true ? { final: true } : {}),
        ...(values["yes"] === true ? { yes: true } : {}),
      });
      break;
    }
    case "image cutout":
      method = "image.cutout";
      if (str("mask") === undefined) throw new UsageError("`frameshell image cutout` needs --mask <png>: a grayscale PNG at the photo's size, white = keep.");
      Object.assign(params, { clip: args[0], mask: str("mask") });
      break;
    case "multicam turns":
      method = "multicam.turns";
      params["group"] = args[0];
      break;
    case "direct ":
      method = "multicam.direct";
      Object.assign(params, {
        group: args[0],
        template: str("template"),
        rules: str("rules"),
        from: when("from"),
        to: when("to"),
        replaceHuman: values["replace-human"] === true ? true : undefined,
      });
      break;
    case "duck ": {
      method = "track.duck";
      const duckGap = (): number | undefined => {
        const raw = list("gap");
        if (raw === undefined) return undefined;
        if (raw.length > 1) throw new UsageError("--gap: pass it once for `duck` (seconds).");
        return seconds(raw[0]!, "--gap");
      };
      const under = list("under");
      if (under === undefined) throw new UsageError("`frameshell duck <track>` needs --under <track>: the track with the voice (repeat it for more).");
      Object.assign(params, {
        track: args[0],
        under,
        depth: num("depth"),
        attackMs: num("attack"),
        releaseMs: num("release"),
        threshold: num("threshold"),
        gap: duckGap(),
        level: str("level") === "style" ? "style" : num("level"),
      });
      break;
    }
    case "cleanup":
      method = "cleanup";
      if (values["no-pauses"] === true && values["pauses"] !== undefined) throw new UsageError("Pass --pauses <s> or --no-pauses, not both.");
      if (values["no-pauses"] === true && values["retakes"] !== true) throw new UsageError("--no-pauses leaves nothing to look for without --retakes.");
      Object.assign(params, {
        pauses: values["no-pauses"] === true ? false : num("pauses"),
        breath: num("breath"),
        retakes: values["retakes"] === true ? true : undefined,
        minConfidence: num("min-confidence"),
        skip: list("skip")?.flatMap((ids) => ids.split(",")).map((id) => id.trim()).filter((id) => id !== ""),
        dryRun: values["dry-run"] === true ? true : undefined,
      });
      break;
    case "music fit":
      method = "music.fit";
      if (values["end"] === undefined) throw new UsageError("`frameshell music fit <clip>` needs --end <time>: seconds, a marker id or label, or beat:N / bar:N.");
      Object.assign(params, {
        clip: args[0],
        end: when("end"),
        from: when("from"),
        hit: num("hit"),
        exact: values["exact"] === true ? true : undefined,
        skip: list("skip")?.flatMap((ids) => ids.split(",")).map((id) => id.trim()).filter((id) => id !== ""),
        dryRun: values["dry-run"] === true ? true : undefined,
      });
      break;
    case "music candidates":
      method = "music.candidates";
      Object.assign(params, {
        assets: args,
        end: when("end"),
        from: when("from"),
        loudness: num("loudness"),
        dryRun: values["dry-run"] === true ? true : undefined,
      });
      break;
    case "music pick":
      method = "music.pick";
      Object.assign(params, {
        track: args[0],
        keep: values["keep"] === true ? true : undefined,
        dryRun: values["dry-run"] === true ? true : undefined,
      });
      break;
    case "music shape":
      method = "music.shape";
      Object.assign(params, {
        clip: args[0],
        drop: list("drop")?.map((raw) => whenOf(raw, "drop")),
        ending: when("ending"),
        endOnBar: values["end-on-bar"] === true ? true : undefined,
        lead: num("lead"),
        depth: num("depth"),
        hold: num("hold"),
        release: num("release"),
        fade: num("fade"),
        build: num("build"),
        buildFrom: num("build-from"),
        buildTo: num("build-to"),
        clear: values["clear"] === true ? true : undefined,
        dryRun: values["dry-run"] === true ? true : undefined,
      });
      break;
    case "music grid": {
      method = "music.grid";
      const to = str("to");
      if (to !== undefined && to !== "beat" && to !== "bar") throw new UsageError(`--to: expected beat or bar, got "${to}".`);
      const trim = str("trim");
      if (trim !== undefined && trim !== "tail" && trim !== "head") throw new UsageError(`--trim: expected tail or head, got "${trim}".`);
      const tracks = str("tracks");
      if (tracks !== undefined && tracks !== "all" && tracks !== "video") throw new UsageError(`--tracks: expected all or video, got "${tracks}".`);
      Object.assign(params, {
        to,
        maxShift: num("max-shift"),
        trim,
        tracks,
        skip: list("skip")?.flatMap((ids) => ids.split(",")).map((id) => id.trim()).filter((id) => id !== ""),
        dryRun: values["dry-run"] === true ? true : undefined,
      });
      break;
    }
    case "history ":
      if (args[0] === "sound") {
        if (args.length !== 2) throw new UsageError("`frameshell history sound` takes one argument: the transaction or operation id.");
        if (values["since"] !== undefined) throw new UsageError("`frameshell history sound` does not take --since.");
        method = "history.sound";
        params["target"] = args[1];
        break;
      }
      if (args.length > 0) throw new UsageError(`\`frameshell history\` takes no argument, got "${args[0]}" (\`history sound <tx|op>\` compares the sound around one).`);
      method = "history";
      params["since"] = str("since");
      break;
    case "revert ":
      method = "revert";
      params["target"] = args[0];
      break;
    default:
      method = "cut";
      if (values["from"] === undefined || values["to"] === undefined) throw new UsageError("`frameshell cut` needs --from <s> and --to <s>.");
      Object.assign(params, { from: when("from"), to: when("to"), tracks: args.length > 0 ? args : undefined, ...snap(), ...snapTo() });
  }
  const clean = (value: Record<string, unknown> | undefined) =>
    value && Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
  if (params["transform"]) params["transform"] = clean(params["transform"] as Record<string, unknown>);
  if (params["style"]) params["style"] = clean(params["style"] as Record<string, unknown>);
  if (params["backdrop"]) params["backdrop"] = clean(params["backdrop"] as Record<string, unknown>);
  if (params["chromaKey"]) params["chromaKey"] = clean(params["chromaKey"] as Record<string, unknown>);
  if (params["grade"]) params["grade"] = clean(params["grade"] as Record<string, unknown>);
  if (params["motionBlur"]) params["motionBlur"] = clean(params["motionBlur"] as Record<string, unknown>);
  if (params["vignette"]) params["vignette"] = clean(params["vignette"] as Record<string, unknown>);
  if (params["grain"]) params["grain"] = clean(params["grain"] as Record<string, unknown>);
  const voiceFromStyle = method === "clip.set" && values["voice"] === true;
  const screenFromClip = method === "clip.set" && values["chroma-key"] === "auto";
  const glassFromStyle = method === "clip.set" && values["glass"] === true;
  return {
    kind: "timeline",
    method,
    params: clean(params)!,
    withCwd: true,
    ...(voiceFromStyle ? { voiceFromStyle } : {}),
    ...(glassFromStyle ? { glassFromStyle } : {}),
    ...(screenFromClip ? { screenFromClip } : {}),
  };
}

/** Run a parsed timeline command; returns stdout text. `onProgress` gets the progress of long ones (`multicam faces`). */
export async function executeTimeline(
  conn: DaemonConnection,
  inv: TimelineInvocation,
  cwd: string,
  json: boolean,
  onProgress?: (progress: Progress) => void,
  exit?: { code: number },
): Promise<string> {
  const params = inv.withCwd ? { cwd, ...inv.params } : inv.params;
  if (inv.voiceFromStyle || inv.glassFromStyle) {
    const { style } = await conn.request("style.show", { cwd });
    const resolved = style ?? resolveStyle(null);
    if (inv.voiceFromStyle) params["audioEffects"] = voiceChainOf(resolved.sound.voice);
    if (inv.glassFromStyle) params["backdrop"] = { ...glassOf(resolved.glass), ...(params["backdrop"] as object | undefined) };
  }
  if (inv.screenFromClip) {
    const { color } = await conn.request("chroma.detect", { cwd, timeline: params["timeline"], clip: params["clip"] } as never);
    params["chromaKey"] = { ...(params["chromaKey"] as object), color };
  }
  // Params are validated by the daemon against the method registry.
  const result = (await conn.request(inv.method, params as never, onProgress ? { onProgress } : {})) as unknown;
  if (inv.method === "timeline.show") {
    // Compact on purpose: agents read this, and indentation roughly doubles its tokens.
    return json ? `${JSON.stringify(result)}\n` : formatTimeline(result as TimelineView);
  }
  if ((inv.method === "clip.verify" || inv.method === "clip.textFit") && !(result as { ok: boolean }).ok && exit) exit.code = 1;
  if (json) return `${JSON.stringify(result, null, 2)}\n`;
  if (inv.method === "track.list") return formatTracks(result as Parameters<typeof formatTracks>[0]);
  if (inv.method === "marker.list") return formatMarkers(result as MarkerListResult);
  if (inv.method === "tempo.show") return formatTempo(result as MethodResult<"tempo.show">);
  if (inv.method === "history") return formatHistory(result as HistoryResult);
  if (inv.method === "history.sound") return formatHistorySound(result as MethodResult<"history.sound">);
  if (inv.method === "tx.begin") {
    const { tx, label } = result as MethodResult<"tx.begin">;
    return `Began ${tx} "${label}"\n`;
  }
  if (inv.method === "tx.commit") {
    const { tx, label, operations } = result as MethodResult<"tx.commit">;
    return `Committed ${tx} "${label}" (${operations} operation${operations === 1 ? "" : "s"})\n`;
  }
  if (inv.method === "tx.abort") {
    const { tx, label, reverted, proposal, config } = result as MethodResult<"tx.abort">;
    const lines = [...reverted.map((r) => `  ${r.timeline}: revision ${r.revision} · op ${r.operation.id}`), ...config.map(formatConfigRevert)];
    const outcome = proposal
      ? `: the undo waits for review as proposal ${proposal.tx}; run \`frameshell proposal wait\`${reverted.length === 0 ? "" : ". Undone at once:"}`
      : reverted.length + config.length === 0
        ? " (nothing to undo)"
        : ", changes undone:";
    return `Aborted ${tx} "${label}"${outcome}\n${lines.map((l) => `${l}\n`).join("")}`;
  }
  if (inv.method === "revert") {
    const { config, ...reverted } = result as MethodResult<"revert">;
    const timelineReverted = !config.some((op) => op.id === reverted.operation.id);
    const lines = config.map(formatConfigRevert).map((line) => `${line}\n`).join("");
    return timelineReverted ? `${formatOperation(reverted)}${lines}` : `${lines}revision ${reverted.revision} (timeline unchanged) · tx ${reverted.operation.tx}\n`;
  }
  if (inv.method === "cleanup") return formatCleanup(result as CleanupResult);
  if (inv.method === "music.fit") return formatMusicFit(result as MusicFitResult);
  if (inv.method === "music.candidates") return formatMusicCandidates(result as MusicCandidatesResult);
  if (inv.method === "music.pick") return formatMusicPick(result as MusicPickResult);
  if (inv.method === "music.shape") return formatMusicShape(result as MusicShapeResult);
  if (inv.method === "music.grid") return formatMusicGrid(result as MusicGridResult);
  if (inv.method === "multicam.create") return formatMulticamCreate(result as MulticamCreateResult);
  if (inv.method === "multicam.gallery") return formatMulticamGallery(result as MulticamGalleryResult);
  if (inv.method === "multicam.turns") return formatMulticamTurns(result as MulticamTurnsResult);
  if (inv.method === "multicam.direct") return formatMulticamDirect(result as MulticamDirectResult);
  if (inv.method === "multicam.faces") return formatMulticamFaces(result as MulticamFacesResult);
  if (inv.method === "captions.set") return formatCaptions(result as CaptionsSetResult);
  if (inv.method === "clip.reframe") return formatClipReframe(result as ClipReframeResult);
  if (inv.method === "clip.zoom") return formatClipZoom(result as ClipZoomResult);
  if (inv.method === "clip.verify") return formatClipVerify(result as ClipVerifyResult);
  if (inv.method === "clip.textFit") return formatClipTextFit(result as ClipTextFitResult);
  if (inv.method === "chroma.detect") return formatChromaDetect(result as ChromaDetectResult);
  if (inv.method === "grade.analyze") return formatGradeAnalyze(result as GradeAnalyzeResult);
  if (inv.method === "grade.looks") return formatGradeLooks(result as GradeLooksResult);
  if (inv.method === "grade.compare") return formatGradeCompare(result as GradeCompareResult);
  if (inv.method === "clip.compare") return formatClipCompare(result as ClipCompareResult);
  if (inv.method === "track.duck") return formatTrackDuck(result as TrackDuckResult);
  if (inv.method === "clip.freeze" || inv.method === "clip.reverse") {
    const { asset, clip } = result as MethodResult<"clip.reverse">;
    return `${inv.method === "clip.freeze" ? "Still" : "Reversed copy"} ${asset} · clip ${clip}\n${formatOperation(result as OperationResult)}`;
  }
  if (inv.method === "clip.stabilize") {
    const { asset, clip, zoom } = result as MethodResult<"clip.stabilize">;
    return `Steady copy ${asset} · clip ${clip} · enlarged ${Math.round((zoom - 1) * 1000) / 10} %\n${formatOperation(result as OperationResult)}`;
  }
  if (inv.method === "image.cutout") {
    const { asset, track, clip } = result as MethodResult<"image.cutout">;
    return `Cut-out ${asset} · layer ${clip} on new track ${track}\n${formatOperation(result as OperationResult)}`;
  }
  return formatOperation(result as OperationResult);
}

/** `clip verify` for people: the verdict, one line per probe, then the worst frame and element. */
export function formatClipVerify(result: ClipVerifyResult): string {
  const { probes, worst } = result;
  const failed = probes.filter((probe) => !probe.ok).length;
  const lines = [
    `${result.ok ? "OK" : "FAIL"} · ${result.type} clip ${result.clip} of ${result.timeline} · ${probes.length} probes at ${result.size.width}x${result.size.height}, ` +
      `${result.distinct} different pictures · tolerance ${result.tolerance}/255` +
      (result.ok ? "" : ` · ${failed} of ${probes.length} probes differ after a reseek`),
  ];
  for (const probe of probes) {
    lines.push(`  ${probe.at.toFixed(3).padStart(8)} s  after ${probe.reseekFrom.toFixed(3)} s  max ${String(probe.max).padStart(3)}/255  ${probe.pixels} px over  ${probe.ok ? "ok" : "DIFFERS"}`);
  }
  if (worst) {
    const element = worst.element ? `${worst.element.selector}${worst.element.text === "" ? "" : ` "${worst.element.text}"`}` : "nothing paints there (transparent)";
    lines.push(`Worst: ${worst.at.toFixed(3)} s, pixel ${worst.pixel.x},${worst.pixel.y}, ${worst.max}/255 · ${element}`);
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (!result.ok) {
    lines.push("The picture depends on the order frames are painted. Look for CSS transitions, timers, requestAnimationFrame, Date, unseeded random, will-change or 3D transforms on that element.");
  }
  return `${lines.join("\n")}\n`;
}

/** `clip text-fit` for people: the verdict, then one line per problem, worst first. */
export function formatClipTextFit(result: ClipTextFitResult): string {
  const tried = result.tried.length > 0 ? ` · trying ${result.tried.join(", ")}` : "";
  const lines = [
    `${result.ok ? "OK" : "FAIL"} · ${result.type} clip ${result.clip} of ${result.timeline} · ${result.lines} text element${result.lines === 1 ? "" : "s"} at ` +
      `${result.size.width}x${result.size.height}, ${result.at.join(" ")} s${tried}` +
      (result.ok ? "" : ` · ${result.problems.length} do${result.problems.length === 1 ? "es" : ""} not fit`),
  ];
  for (const problem of result.problems) {
    const what = problem.kind === "outside" ? "past the frame" : "past its box";
    lines.push(`  ${problem.selector} "${problem.text}" ${what} by ${problem.by} px on the ${problem.side} at ${problem.at.toFixed(3)} s`);
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (!result.ok) lines.push("Shorten the text, or give the clip a smaller size or a wider box for it (its props, or clip set --elements).");
  return `${lines.join("\n")}\n`;
}

/** What a grade report names after the clip: its source file, else the kind of clip (a generated clip has no file, a nested one is a timeline). */
function clipSubject(result: { asset: string | null; kind: "media" | "generated" | "timeline" }): string {
  return result.asset ?? (result.kind === "timeline" ? "nested timeline" : "generated clip");
}

/** `grade analyze` for people: what was measured, the levels, then the suggestion with its reasons and the command that applies it. */
export function formatGradeAnalyze(result: GradeAnalyzeResult): string {
  const { levels } = result;
  const { luma } = levels;
  const sign = (value: number) => (value > 0 ? `+${value}` : String(value));
  const where = result.mode === "frame" ? `at ${result.from.toFixed(3)} s` : `${result.frames} frame${result.frames === 1 ? "" : "s"} from ${result.from.toFixed(3)} to ${result.to.toFixed(3)} s`;
  const lines = [
    `Grade analysis of ${result.clip} (${clipSubject(result)}) on ${result.timeline} · ${where}`,
    `  luma  min ${luma.min}  shadows ${luma.low}  mean ${luma.mean}  highlights ${luma.high}  max ${luma.max}`,
    `  saturation ${levels.saturation}  warmth ${sign(levels.warmth)} (red - blue)  tint ${sign(levels.tint)} (green - red/blue)`,
  ];
  if (result.current) lines.push(`  the clip's grade now: ${JSON.stringify(result.current)}`);
  lines.push(result.flags === "" ? "No correction suggested:" : "Suggested correction (not applied):");
  for (const reason of result.reasons) lines.push(`  ${reason}`);
  if (result.flags !== "") lines.push(`Apply: frameshell clip set ${result.clip} ${result.flags}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

/** `chroma detect` for people: the colour, where it was read, and the command that keys it. */
function formatChromaDetect(result: ChromaDetectResult): string {
  const where = result.share === null ? "at the point" : `on ${Math.round(result.share * 100)}% of the edges`;
  return `${result.color}  ${where} of ${result.asset}, ${result.at} s\nKey it: frameshell clip set ${result.clip} --chroma-key "${result.color}"\n`;
}

/** `grade looks` for people: each built-in look with what it does and its numbers as `clip set` flags. */
export function formatGradeLooks(result: GradeLooksResult): string {
  const lines = ["Built-in looks (plain numbers, no LUT files; a clip keeps its own copy):"];
  for (const look of result.looks) {
    lines.push(`  ${look.name.padEnd(8)} ${look.summary}`);
    const g = look.grade;
    lines.push(`           exposure ${g.exposure ?? 0}  temperature ${g.temperature ?? 0}  tint ${g.tint ?? 0}  contrast ${g.contrast ?? 1}  saturation ${g.saturation ?? 1}`);
  }
  lines.push("Keep one with `frameshell clip set <clip> --grade-look <name>` (explicit --grade-* flags win over it), or see it first: `frameshell grade compare <clip> --look <name>`.");
  return `${lines.join("\n")}\n`;
}

/** `grade compare` for people: the image, then each tile's number, name and the `clip set` flags that keep it. */
export function formatGradeCompare(result: GradeCompareResult): string {
  const lines = [
    `Grade compare of ${result.clip} (${clipSubject(result)}) on ${result.timeline} · frame ${result.frame} at ${result.at.toFixed(3)} s · ${result.tiles.length} tiles, ${result.columns}x${result.rows}`,
    `  ${result.path} (${result.width}x${result.height})`,
  ];
  for (const tile of result.tiles) {
    const keep = tile.flags === "" ? "(the clip's grade now)" : `frameshell clip set ${result.clip} ${tile.flags}`;
    lines.push(`  ${tile.label.padEnd(18)} ${keep}`);
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  lines.push("Nothing changed: open the image, then keep a look with its clip set command.");
  return `${lines.join("\n")}\n`;
}

/** `clip compare` for people: the image, then each tile's number, name and the `clip set` flags that keep it. */
export function formatClipCompare(result: ClipCompareResult): string {
  const lines = [
    `Clip compare of ${result.clip} (${result.type}) on ${result.timeline} · frame ${result.frame} at ${result.at.toFixed(3)} s · ${result.tiles.length} tiles, ${result.columns}x${result.rows}`,
    `  ${result.path} (${result.width}x${result.height})`,
  ];
  const own = result.tiles[0]?.source;
  for (const tile of result.tiles) {
    const source = tile.source !== own ? ` (source ${tile.source ?? "none"}: clip add it again to keep)` : "";
    const keep = tile.kind === "current" ? "(the clip as it is)" : tile.flags === "" ? `(same props as the clip)${source}` : `frameshell clip set ${result.clip} ${tile.flags}${source}`;
    lines.push(`  ${tile.label.padEnd(18)} ${keep}`);
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  lines.push("Nothing changed: open the image, then keep a look with its clip set command.");
  return `${lines.join("\n")}\n`;
}

function formatCaptions(result: CaptionsSetResult): string {
  const lines = [`Captions on ${result.track}: ${result.phrases} phrase${result.phrases === 1 ? "" : "s"}, ${result.words} word${result.words === 1 ? "" : "s"}`];
  for (const cue of result.cues) lines.push(`  ${cue.start}–${cue.end} s  ${cue.text}${cue.entry === "none" ? "" : `  [${cue.entry}]`}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n${formatOperation(result)}`;
}

function formatMusicFit(result: MusicFitResult): string {
  const s = (value: number) => `${value.toFixed(2)} s`;
  const { hit, before, after } = result;
  const lines = [`Music fit of ${result.clip} (${result.asset}) on ${result.track} · ${result.mode}${result.dryRun ? " · dry run" : ""}`];
  const how = hit.source === "given" ? "given" : `found, confidence ${Math.round(hit.confidence * 100)} %, +${hit.rise} dB`;
  lines.push(`  final hit at ${s(hit.at)} of the file (${how}) lands on ${s(result.landsAt)} (asked ${s(result.end)}, ${result.offsetMs >= 0 ? "+" : ""}${result.offsetMs} ms)`);
  lines.push(`  music starts at ${s(after.start)}, plays to ${s(after.end)}; ${s(result.tail)} after the hit`);
  lines.push(`  was start ${s(before.start)}, in ${s(before.in)}, speed ${before.speed}; now start ${s(after.start)}, in ${s(after.in)}, speed ${after.speed}`);
  if (result.speedChangePercent !== null) lines.push(`  speed ${result.speedChangePercent >= 0 ? "+" : ""}${result.speedChangePercent} %`);
  if (result.introCut > 0) lines.push(`  intro dropped: ${s(result.introCut)}`);
  if (result.silentBefore > 0) lines.push(`  nothing plays in the first ${s(result.silentBefore)}: the track is shorter than the picture before the hit`);
  if (result.steps.length > 0) {
    lines.push("Steps:");
    for (const step of result.steps) lines.push(`  ${step.id.padEnd(6)}${step.detail}${step.skippable ? `  (--skip ${step.id})` : ""}`);
  }
  if (hit.candidates.length > 1) lines.push(`Other strong hits (--hit): ${hit.candidates.slice(0, -1).map((candidate) => s(candidate.at)).join(", ")}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.applied && result.tx) lines.push(`revision ${result.revision} · tx ${result.tx}`);
  return `${lines.join("\n")}\n`;
}

function formatMusicGrid(result: MusicGridResult): string {
  const { grid } = result;
  const source = grid.source === "beats" ? `measured, confidence ${grid.confidence === null ? "?" : Math.round(grid.confidence * 100)} %` : "nominal";
  const lines = [
    `Music grid · ${result.moved} of ${result.cuts.length} cut${result.cuts.length === 1 ? "" : "s"} onto ${result.to === "bar" ? "bar starts" : "beats"} · ${grid.bpm} BPM (${source}${grid.clip ? `, clip ${grid.clip}` : ""}) · max shift ${result.maxShift} s${result.dryRun ? " · dry run" : ""}`,
  ];
  for (const cut of result.cuts) {
    const off = cut.shiftMs === null ? "" : ` ${cut.shiftMs >= 0 ? "+" : ""}${cut.shiftMs} ms to ${cut.ref} (${cut.beat} s)`;
    const clips = cut.out === null ? `${cut.in} (entry)` : `${cut.out} | ${cut.in}${cut.kind === "program" ? " (shots)" : ""}`;
    lines.push(`  ${(cut.id ?? "").padEnd(4)}${cut.at.toFixed(3).padStart(9)} s  ${clips}  ${cut.status}${off}${cut.reason ? `: ${cut.reason}` : ""}`);
    for (const warning of cut.warnings) lines.push(`        warning: ${warning}`);
  }
  if (result.shape) {
    const list = result.shape.drops.map((drop) => `${drop.from} to ${drop.to} s`).join(", ");
    lines.push(`Music shape hits of ${result.shape.clip} follow their shots: ${list}${result.shape.rerun ? "" : " (not run again: see the warnings)"}`);
  }
  if (result.moved > 0 && result.trim === "head") lines.push(`Roll edits: nothing ripples; the picture keeps its length`);
  else if (result.moved > 0) lines.push(`Ripple on ${result.ripple.join(", ") || "the cut's own track"}; the picture gets ${result.durationChange >= 0 ? "+" : ""}${result.durationChange} s`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.applied && result.tx) lines.push(`revision ${result.revision} · tx ${result.tx} (\`frameshell revert ${result.tx}\` undoes it)`);
  return `${lines.join("\n")}\n`;
}

function formatMusicShape(result: MusicShapeResult): string {
  const s = (value: number) => `${value.toFixed(2)} s`;
  const lines = [`Music shape of ${result.clip} (${result.asset}) on ${result.track}${result.dryRun ? " · dry run" : ""}`];
  if (result.cleared) lines.push("  music keys removed");
  else if (result.settings) {
    const { settings } = result;
    for (const at of result.drops) lines.push(`  steps down ${settings.depth} dB, complete ${s(settings.lead)} before the hit at ${s(at)}, stays down to ${s(at + settings.hold)}, back over ${s(settings.release)}`);
    if (result.ending !== null) lines.push(`  fades out from ${s(result.ending)} over ${s(settings.fade)}`);
  }
  for (const sweep of result.sweeps) lines.push(`  high-pass build ${sweep.startHz} to ${sweep.endHz} Hz over ${s(sweep.to - sweep.from)} of the file (${s(sweep.from)}–${s(sweep.to)}), ending at the hit at ${s(sweep.at)}`);
  if (result.dryRun && result.curve.length > 0) lines.push(`  dip curve: ${result.curve.map((point) => `${point.time} s ${point.dip} dB`).join(", ")}`);
  for (const step of result.steps) lines.push(`  ${step.id.padEnd(6)}${step.detail}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.applied && result.tx) lines.push(`revision ${result.revision} · tx ${result.tx} (\`frameshell revert ${result.tx}\` undoes it)`);
  return `${lines.join("\n")}\n`;
}

function formatMusicCandidates(result: MusicCandidatesResult): string {
  const s = (value: number) => `${value.toFixed(2)} s`;
  const db = (value: number) => `${value > 0 ? "+" : ""}${value} dB`;
  const lines = [`Music candidates · ${result.candidates.length} track${result.candidates.length === 1 ? "" : "s"} at ${result.loudness.target} LUFS (${result.loudness.source === "given" ? "asked" : "the quietest file's own"})${result.dryRun ? " · dry run" : ""}`];
  for (const c of result.candidates) {
    const where = c.track ? `${c.name} (${c.track}, clip ${c.clip})` : c.name;
    lines.push(`  ${c.rank}. ${c.asset}  ${where}${c.muted ? "" : "  unmuted"}`);
    const fit = c.hit && c.landsAt !== null ? `, final hit ${c.hit.source === "given" ? "" : `${Math.round(c.hit.confidence * 100)} % sure `}lands on ${s(c.landsAt)}` : "";
    lines.push(`     ${c.loudness} LUFS, gain ${db(c.gain)}; plays ${s(c.place.start)}–${s(c.place.end)} from ${s(c.place.in)} of the file${fit}`);
    if (c.introCut > 0) lines.push(`     intro dropped: ${s(c.introCut)}`);
    if (c.silentBefore > 0) lines.push(`     nothing plays in the first ${s(c.silentBefore)}: the file is shorter than the picture before the hit`);
    for (const warning of c.warnings) lines.push(`     warning: ${warning}`);
  }
  for (const skip of result.skipped) lines.push(`Left out ${skip.asset}: ${skip.reason}`);
  lines.push(`Ranking: ${result.ranking}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.applied && result.tx) lines.push(`revision ${result.revision} · tx ${result.tx} (\`frameshell revert ${result.tx}\` undoes it)`);
  return `${lines.join("\n")}\n`;
}

function formatMusicPick(result: MusicPickResult): string {
  const { chosen } = result;
  const lines = [`Music pick · ${chosen.name} (${chosen.track}, ${chosen.asset}) kept${chosen.renamedTo ? `, renamed ${chosen.renamedTo}` : ""}${chosen.unmuted ? ", unmuted" : ""}${result.dryRun ? " · dry run" : ""}`];
  for (const track of result.removed) lines.push(`  removed ${track.name} (${track.track}, ${track.asset})`);
  for (const track of result.muted) lines.push(`  muted ${track.name} (${track.track}, ${track.asset}), left in place`);
  for (const track of result.left) lines.push(`  left ${track.name} (${track.track}, ${track.asset}): ${track.reason}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.applied && result.tx) lines.push(`Next: ${result.next}`);
  else if (result.dryRun) lines.push("Dry run: nothing changed; run again without --dry-run.");
  if (result.applied && result.tx) lines.push(`revision ${result.revision} · tx ${result.tx} (\`frameshell revert ${result.tx}\` undoes it)`);
  return `${lines.join("\n")}\n`;
}

function formatCleanup(result: CleanupResult): string {
  const time = (value: number) => value.toFixed(2);
  const lines = [`Cleanup of ${result.timeline} · ${result.words} words looked at · ${result.candidates.length} candidate${result.candidates.length === 1 ? "" : "s"}`];
  for (const c of result.candidates) {
    const words = c.words.length > 0 ? `  “${c.words.map((word) => word.text).join(" ")}”` : "";
    lines.push(`  ${c.id.padEnd(4)}${c.kind.padEnd(8)}${`${time(c.start)}–${time(c.end)} s`.padEnd(16)}${c.duration.toFixed(2)} s  ${Math.round(c.confidence * 100)}%${c.clean ? "" : "  unclean edge"}${words}`);
    lines.push(`      ${c.reason}`);
  }
  if (result.skipped.length > 0) {
    lines.push(`Left alone (${result.skipped.length}):`);
    for (const skip of result.skipped.slice(0, 20)) lines.push(`  ${skip.kind} at ${time(skip.at)} s: ${skip.reason}`);
    if (result.skipped.length > 20) lines.push(`  … and ${result.skipped.length - 20} more (--json lists all)`);
  }
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.candidates.length === 0) lines.push("Nothing to cut.");
  else if (result.dryRun) lines.push(`Dry run: nothing changed. ${time(result.removed)} s would go; run again without --dry-run (--skip <id> leaves candidates out).`);
  else lines.push(`Cut ${time(result.removed)} s · revision ${result.revision} · tx ${result.tx} (\`frameshell revert ${result.tx}\` undoes it)`);
  return `${lines.join("\n")}\n`;
}

function formatMulticamTurns(result: MulticamTurnsResult): string {
  const lines = [`Group ${result.group} · ${result.turns.length} turn${result.turns.length === 1 ? "" : "s"} over ${result.duration} s`];
  for (const turn of result.turns) lines.push(`  ${turn.start}–${turn.end} s  ${turn.angle}  ${turn.name}`);
  for (const { angle, speaker, transcript } of result.speakers) lines.push(`  ${angle}: turns from speaker ${speaker} of ${transcript}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function formatMulticamDirect(result: MulticamDirectResult): string {
  const rules = result.rulesFile ? `${result.template} + ${result.rulesFile}` : result.template;
  const kept = result.kept.length > 0 ? ` · kept ${result.kept.length} shot${result.kept.length === 1 ? "" : "s"} a person chose` : "";
  const lines = [`Directed group ${result.group} on ${result.track} (${rules}): ${result.shots} shot${result.shots === 1 ? "" : "s"}${kept}`];
  if (result.low.length > 0) lines.push(`Low confidence (${result.low.length}), worth a look:`);
  for (const shot of result.low) {
    lines.push(`  ${shot.clip}  ${shot.start}–${shot.end} s  ${shot.shot} ${shot.angles.join(",")}  ${Math.round(shot.confidence * 100)}%  ${shot.reason}`);
  }
  return `${lines.join("\n")}\n${formatOperation(result)}`;
}

function formatClipReframe(result: ClipReframeResult): string {
  const follows = { face: `face in ${result.faces} of ${result.samples} frames`, person: `person's face in ${result.faces} of ${result.samples} frames`, anchor: "fixed anchor" }[result.follows];
  const where = result.inFormat === null ? "" : ` in format ${result.inFormat} only`;
  const lines = [`Reframe ${result.clip} for ${result.format}${where}: ${follows}`];
  if (result.placement) {
    const { scale, x, y } = result.placement;
    const moves = result.keys > 0 ? `${result.keys} keys on x/y` : "static, no keys";
    lines.push(`  scale ${scale} · x ${x} · y ${y} at the start · ${moves}`);
  }
  lines.push(result.tx ? `revision ${result.revision} · tx ${result.tx}` : `Nothing written · revision ${result.revision}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function formatClipZoom(result: ClipZoomResult): string {
  const rests = `${result.rests} rest${result.rests === 1 ? "" : "s"} of the pointer`;
  const zooms = result.zooms > 0 ? `: ${result.zooms} zoom${result.zooms === 1 ? "" : "s"} at ${result.scale}x, ${result.keys} keys on scale, x and y` : "";
  const lines = [`Zoom ${result.clip} from ${result.pointer}, ${rests}${zooms}`];
  lines.push(result.tx ? `revision ${result.revision} · tx ${result.tx}` : `Nothing written · revision ${result.revision}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function formatTrackDuck(result: TrackDuckResult): string {
  const heard = `${result.stretches} stretch${result.stretches === 1 ? "" : "es"} of speech (${result.speechSeconds} s) on ${result.under.join(", ")}`;
  const written = result.changes.updated.length;
  const level = result.level
    ? `Level: voice ${result.level.voice} LUFS, music set to ${result.level.target} LUFS (${result.level.under} dB under${result.level.source === "style" ? ", the style's sound.musicUnderVoice" : ""}): ${result.level.clips.map((c) => `${c.clip} ${c.gain > 0 ? "+" : ""}${c.gain} dB`).join(", ")}\n`
    : "";
  return `Ducked ${result.track} under ${heard}: ${written} clip${written === 1 ? "" : "s"} changed\n${level}${formatOperation(result)}`;
}

function formatMulticamFaces(result: MulticamFacesResult): string {
  const lines = [`Faces in group ${result.group}:`];
  for (const angle of result.angles) {
    const keys = angle.keys > 0 ? `${angle.keys} key${angle.keys === 1 ? "" : "s"} (op ${angle.operation})` : "no keys";
    lines.push(`  ${angle.angle}  ${angle.name}  face in ${angle.faces} of ${angle.samples} frames  ${keys}`);
  }
  if (result.kept.length > 0) lines.push(`Kept the keys of ${result.kept.join(", ")} (--replace redoes them)`);
  lines.push(result.tx ? `revision ${result.revision} · tx ${result.tx}` : `Nothing written · revision ${result.revision}`);
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  return `${lines.join("\n")}\n`;
}

function formatMulticamCreate(result: MulticamCreateResult): string {
  const lines = [`Multicam group ${result.group} · program track ${result.track} · shot ${result.clip} (grid, whole length)`];
  for (const angle of result.sync) {
    const against = angle.against === null ? "" : ` with ${angle.against}`;
    const match = angle.confidence === null ? "reference" : `confidence ${Math.round(angle.confidence * 100)}%${angle.synced ? against : " (not synced)"}`;
    lines.push(`  ${angle.kind === "mic" ? "mic " : ""}${angle.angle}  ${angle.name}  ${angle.asset}  offset ${angle.offset} s  ${match}`);
  }
  return `${lines.join("\n")}\n${formatOperation(result)}`;
}

function formatMulticamGallery(result: MulticamGalleryResult): string {
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  const counted = `${result.tiles.length} tiles from ${result.samples} frames, confidence ${percent(result.confidence)}`;
  const lines = [
    result.clip === null
      ? `Added to multicam group ${result.group}: ${counted}`
      : `Multicam group ${result.group} · program track ${result.track} · shot ${result.clip} (grid, whole length) · ${counted}`,
  ];
  for (const tile of result.tiles) {
    const crop = (["left", "top", "right", "bottom"] as const).map((side) => `${side} ${tile.crop[side] ?? 0}`).join(" ");
    lines.push(`  ${tile.angle}  ${tile.name}  crop ${crop}  confidence ${percent(tile.confidence)}`);
  }
  if (result.layouts.length > 1) {
    lines.push("Layouts:");
    for (const layout of result.layouts) {
      lines.push(`  ${layout.start}–${layout.end} s  ${layout.tiles === 0 ? "no tile grid" : `${layout.tiles} tiles`}${layout.used ? "  (used)" : ""}`);
    }
  }
  if (result.mic) lines.push(result.clip === null ? `Sound: mic ${result.mic}` : `Sound: mic ${result.mic} (the recording's own track, once for every tile)`);
  return `${lines.join("\n")}\n${formatOperation(result)}`;
}

function formatHistory(result: HistoryResult): string {
  const since = result.since ? ` since ${result.since}` : "";
  if (result.transactions.length === 0) return `No operations on timeline ${result.timeline}${since}.\n`;
  const lines = [`Timeline ${result.timeline}${since} · revision ${result.revision}:`];
  for (const tx of result.transactions) {
    const label = tx.label ? ` "${tx.label}"` : "";
    const count = `${tx.operations.length} op${tx.operations.length === 1 ? "" : "s"}`;
    lines.push(`${tx.tx}  ${tx.author}${label}  ${count}  ${tx.at}`);
    for (const op of tx.operations) {
      const target = op.op === "revert" ? ` ${String(op.args["target"])}` : "";
      const touched = op.touched.length > 0 ? `  ${op.touched.join(", ")}` : "";
      // A config operation changes no timeline (ADR 0036): it says which file instead of a revision.
      const doc = op.doc === "style" ? "style.json" : op.doc === "requirements" ? "requirements.json" : "project config";
      lines.push(`  ${op.id}  ${op.op}${target}${touched}  (${op.doc ? doc : `revision ${op.revision}`})`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** A config `revert` of `revert`/`tx.abort` (ADR 0036). */
function formatConfigRevert(op: ConfigOperation): string {
  return `  project config: op ${op.id} · ${op.touched.join(", ") || "no change"}`;
}

function formatOperation(result: OperationResult): string {
  const { added, updated, removed, range } = result.changes;
  const parts = [
    ...(added.length > 0 ? [`added ${added.join(", ")}`] : []),
    ...(updated.length > 0 ? [`updated ${updated.join(", ")}`] : []),
    ...(removed.length > 0 ? [`removed ${removed.join(", ")}`] : []),
    ...(range ? [`${range.from}–${range.to ?? "?"} s`] : []),
  ];
  const snaps = result.snaps.map(
    (snap) =>
      `snapped ${snap.field}${snap.clip ? ` of ${snap.clip}` : ""} ${snap.requested} -> ${snap.applied} ` +
      (snap.clean ? "(in a pause)" : `(no pause within ±${snap.window} s: quietest frame, speech may be clipped)`),
  );
  const warnings = result.warnings.map((warning) => `warning: ${warning}`);
  return [
    `${result.operation.op}: ${parts.join(" · ") || "no change"}`,
    ...snaps,
    `revision ${result.revision} · op ${result.operation.id} · tx ${result.operation.tx}`,
    ...warnings,
    "",
  ].join("\n");
}

function formatTracks(result: { timeline: string; revision: number; tracks: TrackSummary[]; problems: TimelineProblem[] }): string {
  if (result.tracks.length === 0) {
    return `Timeline ${result.timeline} (revision ${result.revision}) has no tracks. Add one: \`frameshell track add video\`.\n`;
  }
  const lines = [`Timeline ${result.timeline} · revision ${result.revision} · bottom to top:`];
  for (const track of result.tracks) {
    const name = track.name ? ` "${track.name}"` : "";
    const ends = track.end === null ? "end unknown" : `ends ${track.end} s`;
    const detail = track.kind === "subtitles" ? `follows ${track.follows}, ${styleText(track.style)}` : `${track.clips} clip(s), ${ends}`;
    lines.push(`  ${track.id}  ${track.kind}${name}  ${detail}${trackState(track)}`);
  }
  return `${[...lines, ...formatProblems(result.problems)].join("\n")}\n`;
}

function formatTempo(result: MethodResult<"tempo.show">): string {
  const head = `Timeline ${result.timeline} · revision ${result.revision}`;
  if (!result.tempo) return `${head} has no tempo. Set one: \`frameshell tempo set --clip <music clip>\` (measured) or \`frameshell tempo set --bpm 120\` (nominal).\n`;
  const stored = Object.entries(result.tempo).map(([key, value]) => `${key} ${value}`).join(", ");
  const lines = [`${head} · tempo: ${stored}`];
  const { grid } = result;
  if (!grid) {
    lines.push(`  no grid: ${result.problem ?? "nothing to show"}`);
    return `${lines.join("\n")}\n`;
  }
  const facts = [`${grid.bpm} BPM`, `bars of ${grid.meter}`, `${grid.beats.length} beats`, grid.source === "beats" ? `measured from ${grid.asset} (confidence ${grid.confidence?.toFixed(2)}${grid.low ? " LOW" : ""})` : "nominal"];
  lines.push(`  ${facts.join(", ")}`);
  const list = (times: number[]) => (times.length > 12 ? `${times.slice(0, 12).join(" ")} … (${times.length} in all)` : times.join(" "));
  lines.push(`  bar starts: ${list(grid.bars)}`, `  beats: ${list(grid.beats)}`);
  if (grid.low) lines.push("  LOW confidence: --snap-to is refused until the grid is corrected (edits.tempo, edits.downbeat in the beats file) or measured again with --bpm.");
  return `${lines.join("\n")}\n`;
}

function formatMarkers(result: MarkerListResult): string {
  if (result.markers.length === 0) {
    return `Timeline ${result.timeline} (revision ${result.revision}) has no markers. Add one: \`frameshell marker add --at 12.5 --label hook\`.\n`;
  }
  const lines = [`Timeline ${result.timeline} · revision ${result.revision} · ${result.markers.length} marker${result.markers.length === 1 ? "" : "s"}:`];
  for (const marker of result.markers) lines.push(`  ${marker.id}  ${marker.at} s  ${marker.label}${marker.color ? `  (${marker.color})` : ""}`);
  return `${lines.join("\n")}\n`;
}

/** `  muted`, `  locked`, `  hidden`, `  behind <plate>` or several, as a track line ends; empty for a plain track. */
function trackState(track: { muted?: true | undefined; locked?: true | undefined; hidden?: true | undefined; behind?: string | undefined }): string {
  return `${track.muted ? "  muted" : ""}${track.locked ? "  locked" : ""}${track.hidden ? "  hidden" : ""}${track.behind ? `  behind ${track.behind}` : ""}`;
}

/** A subtitle track's look as rendered, e.g. `big-keyword at the bottom`; an unknown preset is named. */
function styleText(stored: TrackSummary["style"]): string {
  const { style, unknownPreset } = resolveSubtitleStyle(stored ?? undefined);
  const preset = unknownPreset ? `${style.preset} (unknown preset "${unknownPreset}")` : style.preset;
  return `${preset} ${style.position === "center" ? "in the center" : `at the ${style.position}`}`;
}

/** Clips whose nested timeline is unavailable, with the fix; nothing when none. */
function formatProblems(problems: TimelineProblem[]): string[] {
  if (problems.length === 0) return [];
  return [`Problems (${problems.length}):`, ...problems.map((problem) => `  ${problem.message}`)];
}

function formatTimeline(view: TimelineView): string {
  const duration = view.duration === null ? "duration unknown" : `${view.duration} s`;
  const lines = [`Timeline ${view.timeline} · revision ${view.revision} · ${view.fps} fps · ${duration}`];
  if (view.tracks.length === 0) lines.push("  (no tracks: `frameshell track add video`)");
  for (const track of view.tracks) {
    const name = track.name ? ` "${track.name}"` : "";
    lines.push(`${track.id}  ${track.kind}${name}${track.follows ? `  follows ${track.follows}` : ""}${trackState(track)}`);
    for (const clip of track.clips) {
      const c = clip as Record<string, unknown> & { id: string; type: string; start: number; end: number | null };
      const what = typeof c["asset"] === "string" ? c["asset"] : typeof c["source"] === "string" ? c["source"] : "";
      const source =
        c["in"] !== undefined || c["out"] !== undefined
          ? `  in ${String(c["in"] ?? 0)}${c["out"] !== undefined ? ` out ${String(c["out"])}` : ""}`
          : "";
      const speed = c["speed"] !== undefined ? `  ×${String(c["speed"])}` : "";
      lines.push(`  ${c.id}  ${c.type} ${what}  ${c.start}–${c.end ?? "?"}${source}${speed}`);
    }
  }
  if (view.markers) lines.push(`Markers: ${view.markers.map((marker) => `${marker.id} ${marker.at} "${marker.label}"`).join(", ")}`);
  if (view.tempo) lines.push(`Tempo: ${Object.entries(view.tempo).map(([key, value]) => `${key} ${value}`).join(", ")} (grid: \`frameshell tempo show\`)`);
  if (view.letterbox) lines.push(`Letterbox: ${Number(view.letterbox.aspect.toFixed(4))}:1`);
  for (const [id, override] of Object.entries(view.formats ?? {})) {
    if (override.letterbox) lines.push(`Letterbox in ${id}: ${Number(override.letterbox.aspect.toFixed(4))}:1`);
  }
  return `${[...lines, ...formatProblems(view.problems)].join("\n")}\n`;
}

/** `history sound`: one line per changed range, tracks in id order, then what did not change or could not be read. */
function formatHistorySound(result: MethodResult<"history.sound">): string {
  const lines: string[] = [];
  if (result.tracks.length === 0) lines.push(`${result.target} changed no sound on ${result.timeline}.`);
  for (const track of result.tracks) {
    lines.push(`${track.name} (${track.track})`);
    for (const range of track.ranges) {
      const what = range.kind === "added" ? "sound added" : range.kind === "removed" ? "sound removed" : `${range.change > 0 ? "+" : ""}${range.change} dB`;
      lines.push(`  ${range.from}-${range.to} s  ${what} (largest ${range.largest > 0 ? "+" : ""}${range.largest} dB)`);
    }
    if (track.more > 0) lines.push(`  …and ${track.more} more`);
  }
  if (result.unchanged.length > 0) lines.push(`Unchanged: ${result.unchanged.join(", ")}`);
  if (result.unheard.length > 0) lines.push(`Not decoded, not compared: ${result.unheard.join(", ")}`);
  return `${lines.join("\n")}\n`;
}
