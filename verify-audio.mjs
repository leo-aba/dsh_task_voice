// Verify the custom-audio playback script end-to-end: run the exact
// AUDIO_SCRIPT body via execFile against a target file and report the exit
// code. Exit 0 proves playback actually STARTED (WAV via SoundPlayer, other
// formats via the WinRT MediaPlayer).
//
// Usage:
//   node verify-audio.mjs <path-to-audio-file>
// Defaults to %TEMP%\dsh-tv-test.wav (a generated test tone).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

// Mirrors lib/index.js AUDIO_SCRIPT (kept in sync manually for this check).
const AUDIO_SCRIPT = String.raw`
$path = $env:DSH_TV_AUDIO
if ($env:DSH_TV_BEEP -eq "1") {
  try { [console]::beep(880, 180); Start-Sleep -Milliseconds 90; [console]::beep(1174, 240) } catch {}
}
if (-not (Test-Path -LiteralPath $path)) { exit 1 }
if ($path -match "\.wav$") {
  try {
    $p = New-Object System.Media.SoundPlayer($path)
    $p.PlaySync()
    exit 0
  } catch {}
}
try {
  [Windows.Media.Playback.MediaPlayer, Windows.Media.Playback, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Core.MediaSource, Windows.Media.Core, ContentType=WindowsRuntime] | Out-Null
  $uri = [Uri]::new("file:///" + $path.Replace("\", "/"))
  $src = [Windows.Media.Core.MediaSource]::CreateFromUri($uri)
  $mp = [Windows.Media.Playback.MediaPlayer]::new()
  $mp.Source = $src
  $mp.Play()
  $started = $false
  for ($i = 0; $i -lt 300; $i++) {
    Start-Sleep -Milliseconds 200
    $state = $mp.PlaybackSession.PlaybackState
    $pos = $mp.PlaybackSession.Position.TotalSeconds
    $dur = $mp.PlaybackSession.NaturalDuration.TotalSeconds
    if ($state -eq 4) { $started = $true }
    if ($started -and ($state -ne 4 -or $pos -ge $dur - 0.2)) { break }
  }
  $mp.Source = $null
  if ($started) { exit 0 } else { exit 1 }
} catch { exit 1 }
`;

const target = process.argv[2] ?? process.env.TEMP + "\\dsh-tv-test.wav";
if (!existsSync(target)) {
  console.error("missing audio file:", target);
  process.exit(2);
}

execFile(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", AUDIO_SCRIPT],
  {
    windowsHide: true,
    timeout: 70000,
    env: { ...process.env, DSH_TV_AUDIO: target, DSH_TV_BEEP: "0" }
  },
  (error, stdout, stderr) => {
    if (stderr) console.error(stderr.trim());
    if (error) {
      console.error("AUDIO SCRIPT FAILED (exit non-zero — playback did not start):", target);
      process.exit(1);
    }
    console.log("AUDIO SCRIPT OK (exit 0 — playback started):", target);
    process.exit(0);
  }
);
