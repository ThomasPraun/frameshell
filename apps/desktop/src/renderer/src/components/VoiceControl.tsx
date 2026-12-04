import { voiceChainOf } from "@frameshell/schema";
import { type NormalizedAudioEffect, VOICE_PRESET_NAMES, type VoicePresetName, voicePreset } from "@frameshell/schema/effects";
import { useState } from "react";
import type { EditOptions, TimelineEdit } from "../../../shared/api.js";
import { t } from "../i18n.js";
import { projectStyle } from "../project-style.js";
import { EFFECT_PARAMS, type EffectKind, type VoiceKind, bypass, hasVoice, missingKinds, movedEarlier, paramOf, voiceEffects, withEffect, withParam, withVoice, withoutEffect } from "../voice/model.js";
import { NumberField } from "./inspector-fields.js";

const EFFECT_NAMES: Record<EffectKind, () => { name: string; title: string }> = {
  highpass: () => ({ name: t.inspector.effectHighpass, title: t.inspector.effectHighpassTitle }),
  denoise: () => ({ name: t.inspector.effectDenoise, title: t.inspector.effectDenoiseTitle }),
  compressor: () => ({ name: t.inspector.effectCompressor, title: t.inspector.effectCompressorTitle }),
  highpassSweep: () => ({ name: t.inspector.effectSweep, title: t.inspector.effectSweepTitle }),
};

/** Named chains as the person reads them (#746); what each is for is in the menu's tooltip. */
const PRESET_NAMES: Record<VoicePresetName, () => string> = {
  clear: () => t.inspector.voicePresetClear,
  podcast: () => t.inspector.voicePresetPodcast,
  "noisy-room": () => t.inspector.voicePresetNoisy,
};

/** Advanced (the effects and their numbers) open in this window: one switch for every clip, closed at first. */
let advancedOpen = false;

/**
 * A media clip's voice chain (ADR 0031): a switch that sets the style's voice chain or bypasses the chain, and
 * while there is one, each effect in processing order with its numbers, a move-earlier and a remove button, and a
 * menu to add a kind the chain lacks. Every change writes the whole list through `clip.set audioEffects`; a bypassed
 * chain comes back from this window's memory (`bypass`), the saved clip holds no flag. The switch, the preset and a
 * bypass only replace voice effects: the builds of `music shape` stay in the list. A preset menu writes the style's
 * chain or a named one (`VOICE_PRESETS`); the effects and their numbers wait under Advanced (#746).
 */
export function VoiceControl({
  clip,
  effects,
  onSend,
  onError,
}: {
  clip: string;
  effects: readonly NormalizedAudioEffect[];
  onSend: (edit: TimelineEdit, options?: EditOptions) => void;
  onError: (message: string) => void;
}) {
  const write = (list: readonly NormalizedAudioEffect[] | null, label: string) =>
    onSend({ op: "clip.set", args: { clip, audioEffects: list ? [...list] : null } }, { label });
  const styleChain = (label: string) =>
    projectStyle().then(
      (style) => write(withVoice(effects, voiceChainOf(style.sound.voice)), label),
      (failure: unknown) => onError((failure as Error).message),
    );
  const on = hasVoice(effects);
  const addable = missingKinds(effects);
  const [advanced, setAdvanced] = useState(advancedOpen);
  const toggleAdvanced = () => {
    advancedOpen = !advanced;
    setAdvanced(advancedOpen);
  };
  const pickPreset = (name: string) => {
    if (name === "style") return void styleChain("Set voice chain");
    const chain = voicePreset(name);
    if (chain) write(withVoice(effects, chain), "Set voice chain");
  };
  return (
    <div className="clip-inspector-group voice-chain" role="group" aria-label={t.inspector.voice}>
      <span className="voice-chain-head">
        <button
          className={`clip-inspector-button clip-inspector-switch${on ? " on" : ""}`}
          aria-pressed={on}
          data-tip={on ? t.inspector.voiceOffTitle : t.inspector.voiceOnTitle}
          onClick={() => {
            if (on) {
              bypass.keep(clip, voiceEffects(effects));
              write(withVoice(effects, null), "Bypass voice chain");
              return;
            }
            const kept = bypass.recall(clip);
            if (kept) write(withVoice(effects, kept), "Add voice chain");
            else void styleChain("Add voice chain");
          }}
        >
          {t.inspector.voice}
        </button>
        {on && (
          <>
            <select
              className="clip-field-select"
              aria-label={t.inspector.voicePreset}
              data-tip={t.inspector.voicePresetTitle}
              value=""
              onChange={(event) => pickPreset(event.target.value)}
            >
              <option value="">{t.inspector.voicePresetNone}</option>
              <option value="style">{t.inspector.voicePresetStyle}</option>
              {VOICE_PRESET_NAMES.map((name) => (
                <option key={name} value={name}>
                  {PRESET_NAMES[name]()}
                </option>
              ))}
            </select>
            <button className="clip-inspector-button" aria-expanded={advanced} data-tip={t.inspector.voiceAdvancedTitle} onClick={toggleAdvanced}>
              {t.inspector.voiceAdvanced}
            </button>
            {advanced && addable.length > 0 && (
              <select
                className="clip-field-select"
                aria-label={t.inspector.voiceAdd}
                value=""
                onChange={(event) => write(withEffect(effects, event.target.value as VoiceKind), "Add voice effect")}
              >
                <option value="">{t.inspector.voiceAddNone}</option>
                {addable.map((kind) => (
                  <option key={kind} value={kind}>
                    {EFFECT_NAMES[kind]().name}
                  </option>
                ))}
              </select>
            )}
            {advanced && <span className="clip-inspector-hint">{t.inspector.voiceHint}</span>}
          </>
        )}
      </span>
      {(advanced || !on) && effects.map((effect, index) => {
        const { name, title } = EFFECT_NAMES[effect.kind]();
        return (
          <span key={`${effect.kind}-${index}`} className="voice-effect" data-effect={effect.kind}>
            <span className="key-control-label voice-effect-name" data-tip={title}>
              {name}
            </span>
            {EFFECT_PARAMS[effect.kind].map((param) => (
              <NumberField
                key={param}
                name={param}
                stored={paramOf(effect, param)!}
                onCommit={(value) => {
                  const next = withParam(effects, index, param, value);
                  if (next) write(next, "Change voice effect");
                }}
              />
            ))}
            {index > 0 && (
              <button
                className="clip-inspector-button"
                aria-label={t.inspector.voiceEarlier(name)}
                data-tip={t.inspector.voiceEarlier(name)}
                onClick={() => write(movedEarlier(effects, index), "Reorder voice effects")}
              >
                ↑
              </button>
            )}
            <button
              className="clip-inspector-button"
              aria-label={t.inspector.voiceRemove(name)}
              data-tip={t.inspector.voiceRemove(name)}
              onClick={() => write(withoutEffect(effects, index), "Remove voice effect")}
            >
              ×
            </button>
          </span>
        );
      })}
    </div>
  );
}
