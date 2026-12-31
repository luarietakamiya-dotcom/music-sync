# RECORD — virtual recording

Load a file or aligned stems, choose the two switches above **RECORD / 生演奏収録**,
then press RECORD to apply them. Switching alone leaves the last B available.
The switches are saved with the project. Both default to on in new projects
and when opening a project saved before these controls were introduced.

| 生感 | 新方式 | RECORD effects |
| --- | --- | --- |
| On | On | Virtual microphone chain followed by the moving SESSION room |
| Off | On | Virtual microphone chain without added room reflections or reverb |
| On | Off | Moving SESSION room alone, including early reflections and a diffuse tail |
| Off | Off | Neither effect. Automatic correction, mastering and selected preferences still apply |

These switches only affect RECORD. The original A remains available for comparison.
They leave any ambience already present in the input or committed STEM mix intact.

Check the stem roles, especially when the filenames are ambiguous. The current
stem settings are used for a separate take. The original mix stays in A. Use
**効果の強さ** to change the amount and press RECORD again. The LIVE venue and
SESSION motion checkbox do not control this mode. Compare at matched loudness.

## Signal paths

- One mixed file uses a virtual stereo or mono room pair, adaptive tone shaping,
  a linked soft-knee RMS compressor when there is headroom in the dynamics,
  gentle parallel saturation and the moving SESSION room. There is no source
  separation or identification of a singer inside a finished mix.
- With stems, the worker reopens the original files. Each active role receives
  a microphone voicing, distance and angle. Bass blends a line signal with
  the coloured path. Drums use a bass-light delayed overhead pair when stereo
  stability allows it. A combined drum stem stays a combined kit.
- Up to four other active microphone positions receive one filtered copy of
  each eligible source. Distance determines delay and attenuation. The sum
  of the tap gains before panning is capped at 0.10. Muted tracks send and
  receive nothing. Bass, wide, hard-panned and unstable inputs skip this path.
  There is no recursive feedback between microphones. Existing seating runs
  once per track. The worker checks the summed peak before rendering the take.
- The take follows the full mix path for finishing. A final comparison with
  the original A checks format, level, crest factor, stereo stability, DC
  and peak safety before replacing B. Unsuccessful or cancelled takes leave
  the previous B available. Audition and export use the existing controls.
- The long WAV path preserves filter and delay state across blocks. Its tone
  plan uses overall metering and a conservative fixed EQ. Only the regular
  path uses the full spectral problem detector. Effects decay within the file
  boundaries. No digital silence or post-roll is appended.

## Core API

```ts
import { autoMixMaster } from '@music-sync/core';

const result = autoMixMaster(audio, 'RECORD', {
  live: { venue: 'session-room', intensity: 'standard', recordRoom: false, recordMic: true }
});
if (result.processed) {
  const candidate = result.processed.audio;
  console.log(candidate.sampleRate, result.finalAfter?.truePeakDbtp);
}
```

For individual sources use `renderFileStems(inputs, { ...options, recording: 0.75 })`
and pass the rendered take to `finishStemMix(take, 'RECORD', options)` with
the appropriate finishing options. The take contains the planar audio collected
by the write callback and the report returned by the renderer. Check
`recordingIsSafe(originalAnalysis, finalAfter)` before replacing the previous
candidate. When `recordMic` is false, omit `recording` at the STEM rendering
step as well. A filter applied at the STEM stage is already in the audio
when the bus is processed. The microphone parameters
are available on `report.tracks[i].microphone`. The renderers do not require
a paid service, an external model or microphone permission.

## Design references and limits

These are original, conservative settings for already recorded audio.
The products below informed the design. No measured impulse responses,
firmware, branded presets or manufacturer DSP algorithms are included.
The simulated positions are fixed starting points, with no physical calibration.

| Reference | Design decision |
| --- | --- |
| [Shure SM58 guide](https://www.shure.com/en-US/docs/guide/SM58) | Vocal midrange emphasis, low-frequency restraint and a closer lead than backing voices |
| [Shure SM57 guide](https://www.shure.com/en-US/docs/guide/SM57) | Instrument presence and the influence of microphone angle and placement |
| [AKG D112 MkII](https://www.akg.com/D112MkII.html) | A restrained low-end and 4 kHz accent on the kit |
| [Neumann U 87 Ai manual](https://www.neumann.com/api/neumann/downloads/download-file?assetId=104d8968dc1411f0871716ac7ce906bd) | Directional pickup and bass response considerations for ensemble and keyboard voicings |
| [dbx 160A specifications](https://dbxpro.com/ja/products/232) | Linked level detection and soft compression. Our 12 ms power average, 9 ms attack and 115 ms release are independent choices |
| [BBE 882i](https://www.bbesound.com/products/sonic-maximizers/882i.aspx) | Separate low contour and high presence adjustments via original filters |
| [Lexicon PCM96 Surround manual](https://lexiconpro.com/en/product_documents/pcm96s_manual_5047786-apdf#page=36) | Independent early reflections and a diffuse decaying field in the existing SESSION renderer |

A/B listening is essential. Printed room ambience or microphone colour in
a supplied file can make the lightest setting preferable.
