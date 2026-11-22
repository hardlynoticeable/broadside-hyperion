<#
.SYNOPSIS
  Generates the offline starship-computer voice alerts into public/audio/voice/<id>.mp3.

.DESCRIPTION
  For each entry in scripts/voice-alerts.json:
    1. Renders the line with the built-in Windows SAPI voice (System.Speech) to a temp WAV.
    2. Uses ffmpeg to prepend a two-tone chime, apply the voice filter chain, normalise
       loudness, trim trailing silence and encode a mono MP3.
  Idempotent: existing outputs are overwritten. Requires Windows PowerShell 5.1 and ffmpeg on PATH.
  See docs/voice-alerts.md for the design notes and how to add an alert.

  Run with:
    powershell -ExecutionPolicy Bypass -File scripts/generate-voice-alerts.ps1
#>
[CmdletBinding()]
param(
    [string]$VoiceName = 'Microsoft Zira Desktop',
    [int]$Rate = -1,
    [int]$SampleRate = 22050,
    [double]$ChimeHighHz = 1320,
    [double]$ChimeLowHz = 990,
    [int]$ChimeToneMs = 90,
    [int]$ChimeGapMs = 120,
    [double]$ChimeVolume = 2.0,
    [int]$HighpassHz = 220,
    [int]$LowpassHz = 6000,
    [double]$ChorusDelayMs = 45,
    [double]$ChorusDecay = 0.3,
    [double]$ChorusSpeedHz = 0.25,
    [double]$ChorusDepthMs = 1.8,
    [double]$EchoDelayMs = 40,
    [double]$EchoDecay = 0.12,
    [double]$CompressorThreshold = 0.125,
    [double]$CompressorRatio = 3,
    [double]$LoudnessI = -16,
    [double]$LoudnessTP = -1.5,
    [double]$LoudnessLRA = 7,
    [int]$BitrateKbps = 80,
    [double]$TailPadSec = 0.08,
    [string]$AlertsJson,
    [string]$OutputDir
)

$ErrorActionPreference = 'Stop'
$ic = [System.Globalization.CultureInfo]::InvariantCulture

# Default paths are relative to this script: scripts/ -> project root -> public/audio/voice.
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrEmpty($AlertsJson)) { $AlertsJson = Join-Path $scriptDir 'voice-alerts.json' }
if ([string]::IsNullOrEmpty($OutputDir)) { $OutputDir = Join-Path (Split-Path -Parent $scriptDir) 'public\audio\voice' }

# Format numbers for ffmpeg filter arguments with a dot decimal separator regardless of locale.
function F([double]$value) {
    return $value.ToString('0.###', $ic)
}

function Get-DurationSec([string]$path) {
    $out = & ffprobe -hide_banner -v error -show_entries format=duration -of default=nw=1:nk=1 $path
    if ($LASTEXITCODE -ne 0) { throw "ffprobe failed for $path" }
    return [double]::Parse(([string](@($out)[0])), $ic)
}

# Preflight: ffmpeg and ffprobe on PATH.
foreach ($tool in @('ffmpeg', 'ffprobe')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool was not found on PATH. Install ffmpeg and retry."
    }
}

# Load alert list. -InputObject keeps a JSON array intact even with one entry.
$entries = @(ConvertFrom-Json -InputObject (Get-Content -LiteralPath $AlertsJson -Raw))
if ($entries.Count -eq 0) { throw "No alerts defined in $AlertsJson" }
foreach ($entry in $entries) {
    if ($entry.id -notmatch '^[a-z0-9-]+$') { throw "Alert id '$($entry.id)' must match ^[a-z0-9-]+$" }
    if ([string]::IsNullOrWhiteSpace($entry.text)) { throw "Alert '$($entry.id)' has no text" }
}

Add-Type -AssemblyName System.Speech

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$tempRoot = Join-Path $env:TEMP ('broadside-voice-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

try {
    $installed = @($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name })
    if ($installed -notcontains $VoiceName) {
        throw "SAPI voice '$VoiceName' is not installed on this machine. Installed voices: $($installed -join ', '). Use -VoiceName with one of these (for example 'Microsoft Hazel Desktop')."
    }
    $synth.SelectVoice($VoiceName)
    $synth.Rate = $Rate

    $audioFormat = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
        $SampleRate,
        [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono)

    # Shared filter parts.
    $fadeSec = 0.008
    $toneSec = $ChimeToneMs / 1000.0
    $gapSec = $ChimeGapMs / 1000.0
    $fadeOutStart = $toneSec - $fadeSec
    $normalise = "aformat=sample_fmts=fltp:sample_rates=${SampleRate}:channel_layouts=mono"

    foreach ($entry in $entries) {
        $wavPath = Join-Path $tempRoot ($entry.id + '.wav')
        $mp3Path = Join-Path $OutputDir ($entry.id + '.mp3')

        # 1. Speech render (SAPI).
        $synth.SetOutputToWaveFile($wavPath, $audioFormat)
        $synth.Speak([string]$entry.text)
        $synth.SetOutputToNull()

        # 2. Chime lead-in, speech processing, concat, loudness, tail trim, encode.
        $tone1 = "sine=frequency=$(F $ChimeHighHz):duration=$(F $toneSec):sample_rate=$SampleRate," +
            "afade=t=in:st=0:d=$(F $fadeSec),afade=t=out:st=$(F $fadeOutStart):d=$(F $fadeSec)," +
            "volume=$(F $ChimeVolume),$normalise[c1]"
        $tone2 = "sine=frequency=$(F $ChimeLowHz):duration=$(F $toneSec):sample_rate=$SampleRate," +
            "afade=t=in:st=0:d=$(F $fadeSec),afade=t=out:st=$(F $fadeOutStart):d=$(F $fadeSec)," +
            "volume=$(F $ChimeVolume),$normalise[c2]"
        $gap = "anullsrc=r=${SampleRate}:cl=mono,atrim=end=$(F $gapSec),$normalise[g]"
        $speech = "[0:a]$normalise,highpass=f=$HighpassHz,lowpass=f=$LowpassHz," +
            "chorus=0.7:0.9:$(F $ChorusDelayMs):$(F $ChorusDecay):$(F $ChorusSpeedHz):$(F $ChorusDepthMs)," +
            "aecho=0.8:0.88:$(F $EchoDelayMs):$(F $EchoDecay)," +
            "acompressor=threshold=$(F $CompressorThreshold):ratio=$(F $CompressorRatio):attack=5:release=60:makeup=2[sp]"
        $tail = "[c1][c2][g][sp]concat=n=4:v=0:a=1," +
            "loudnorm=I=$(F $LoudnessI):TP=$(F $LoudnessTP):LRA=$(F $LoudnessLRA)," +
            "areverse,silenceremove=start_periods=1:start_duration=0.05:start_threshold=-50dB:start_silence=$(F $TailPadSec)," +
            "areverse[out]"
        $graph = "$tone1;$tone2;$gap;$speech;$tail"

        $ffArgs = @(
            '-hide_banner', '-loglevel', 'error', '-y',
            '-i', $wavPath,
            '-filter_complex', $graph,
            '-map', '[out]',
            '-ac', '1',
            '-ar', [string]$SampleRate,
            '-c:a', 'libmp3lame',
            '-b:a', ([string]$BitrateKbps + 'k'),
            $mp3Path
        )
        & ffmpeg @ffArgs
        if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed for alert '$($entry.id)' (exit $LASTEXITCODE)" }

        $duration = Get-DurationSec $mp3Path
        $sizeKb = [math]::Round((Get-Item -LiteralPath $mp3Path).Length / 1KB, 1)
        Write-Host ("Wrote {0} ({1} s, {2} KB)" -f $mp3Path, $duration.ToString('0.00', $ic), $sizeKb)
    }
}
finally {
    $synth.Dispose()
    if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
}
