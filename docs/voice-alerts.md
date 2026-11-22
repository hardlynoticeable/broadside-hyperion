# Voice Alerts

BROADSIDE HYPERION plays short spoken alerts in the style of a starship computer, for example "Ion surge imminent." This document covers the voice choice, the generation pipeline, how to regenerate the audio, how to add a new alert, and how alerts are routed to stations.

## Voice choice

The alerts use **Microsoft Zira Desktop**, a calm, clear, US-English female synthesized voice. It suits a generic starship computer: neutral, unemotional and easy to understand over the noise of a battle.

- The voice is a generic synthesized voice that ships with Windows. It does not imitate, clone or represent any real person.
- Generation is fully offline. It uses the built-in Windows SAPI engine (`System.Speech`). No external TTS service, cloud API or network call is involved.
- The output is committed to the repository under `public/audio/voice/`, so other machines and LAN clients do not need Zira (or any SAPI voice) to play the alerts.

**Fallback:** if Zira is not installed on a machine, `Microsoft Hazel Desktop` (en-GB, female) works with the same processing chain. Pass it with `-VoiceName`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/generate-voice-alerts.ps1 -VoiceName "Microsoft Hazel Desktop"
```

Because outputs are committed, regeneration is only needed when the alert text or the processing changes.

## Files

| Path | Purpose |
|---|---|
| `scripts/voice-alerts.json` | The alert list: `[{ "id": "...", "text": "..." }]`. |
| `scripts/generate-voice-alerts.ps1` | Renders each alert with SAPI and post-processes it with ffmpeg. All tunable parameters are at the top of the file. |
| `public/audio/voice/<id>.mp3` | Generated output, one MP3 per alert. Committed. |

## Regenerating

Requires Windows PowerShell 5.1 (built into Windows 10/11) and `ffmpeg` / `ffprobe` on `PATH`.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/generate-voice-alerts.ps1
```

The script is idempotent: existing `public/audio/voice/<id>.mp3` files are overwritten. It prints each file written with its duration and size. If the requested SAPI voice is missing, it stops and lists the installed voices.

## SAPI settings

| Setting | Value |
|---|---|
| Engine | `System.Speech.Synthesis.SpeechSynthesizer` |
| Voice | `Microsoft Zira Desktop` (`-VoiceName`) |
| Rate | `-1` (`-Rate`) |
| Output format | `SpeechAudioFormatInfo(22050, Sixteen, Mono)` (`-SampleRate`) |
| Output | `SetOutputToWaveFile()` into a per-run subfolder of `$env:TEMP`, removed after the run |

## ffmpeg chain

The final MP3 is `[chime][speech]`, processed as follows. Values shown are the script defaults. Each is a parameter at the top of `generate-voice-alerts.ps1`.

**Chime lead-in** (two sine tones, about 120 ms of silence before speech):

```
sine=frequency=1320:duration=0.09:sample_rate=22050,afade=t=in:st=0:d=0.008,afade=t=out:st=0.082:d=0.008,volume=2,aformat=sample_fmts=fltp:sample_rates=22050:channel_layouts=mono[c1]
sine=frequency=990:duration=0.09:sample_rate=22050,afade=t=in:st=0:d=0.008,afade=t=out:st=0.082:d=0.008,volume=2,aformat=sample_fmts=fltp:sample_rates=22050:channel_layouts=mono[c2]
anullsrc=r=22050:cl=mono,atrim=end=0.12,aformat=sample_fmts=fltp:sample_rates=22050:channel_layouts=mono[g]
```

**Speech processing:**

```
[0:a]aformat=sample_fmts=fltp:sample_rates=22050:channel_layouts=mono,highpass=f=220,lowpass=f=6000,chorus=0.7:0.9:45:0.3:0.25:1.8,aecho=0.8:0.88:40:0.12,acompressor=threshold=0.125:ratio=3:attack=5:release=60:makeup=2[sp]
```

- `highpass` / `lowpass` (220 Hz / 6 kHz) remove rumble and harshness, which keeps the voice clean and radio-like.
- `chorus` is light (45 ms delay, 0.3 decay, 0.25 Hz speed, 1.8 ms depth). It adds a subtle synthetic sheen without a warbly effect.
- `aecho` (40 ms, decay 0.12) is a small, dry room.
- `acompressor` evens out the level.

**Concat, loudness, trailing trim, and encode:**

```
[c1][c2][g][sp]concat=n=4:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=7,areverse,silenceremove=start_periods=1:start_duration=0.05:start_threshold=-50dB:start_silence=0.08,areverse[out]
```

Then:

```
ffmpeg -hide_banner -loglevel error -y -i <speech.wav> -filter_complex "<graph>" -map "[out]" -ac 1 -ar 22050 -c:a libmp3lame -b:a 80k public/audio/voice/<id>.mp3
```

The `silenceremove` pass (applied in reverse) trims trailing silence from the speech and keeps 80 ms of tail.

Result for `ion-surge-imminent`: MP3, mono, 22050 Hz, about 1.66 s, about 17.5 KB at about 84 kb/s.

## Adding a new alert

1. Add an entry to `scripts/voice-alerts.json`. The `id` must match `^[a-z0-9-]+$`, because it is also the file name:

   ```json
   { "id": "hull-breach", "text": "Hull breach detected." }
   ```

2. Regenerate: `powershell -ExecutionPolicy Bypass -File scripts/generate-voice-alerts.ps1`. Commit the new `public/audio/voice/<id>.mp3`.
3. Add the MP3 path (`/audio/voice/<id>.mp3`) to `APP_SHELL_ASSETS` in `public/sw.js`, so it is available offline and to installed PWAs.
4. Emit a server event for the alert from `GameRoom` (add it to the event list and to `REPLAY_EVENT_TYPES` if it should appear in replay). Include `voiceStation` on the event (see Station routing).
5. On the client, call `SoundSynth.playVoiceAlert(id)`. This helper is added by WI-12. It caches one `Audio` element per id and is gated by the battle-ended state.

## Station routing

Voice alerts play at **one** station of the affected ship, so that a single crew member hears the alert once rather than every station hearing it:

1. The human Helm (`helm`) station, if it is occupied.
2. Otherwise the Gunnery (`weapons`) station.
3. Otherwise the Engineering (`engineer`) station.

This is the same priority as `GameRoom.getClaxxonStation(team)` (`helm`, then `weapons` / Gunnery, then `engineer` / Engineering). The server resolves the station and puts it on the event as `voiceStation`. Clients play the alert only when their own station matches `voiceStation`. Spectator views (`/spectate`) do not play voice alerts.

## Notes

- No real person is impersonated. The voice is the generic Windows SAPI voice, and the alert text is written for the game.
- The generated MP3s are the only runtime dependency. The script is needed only to change the text or the processing.
