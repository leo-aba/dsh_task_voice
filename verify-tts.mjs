// Definitive TTS verification: same invocation path as the plugin (execFile +
// env vars) but WITHOUT swallowing Speak errors, so a failure shows up as a
// non-zero exit / stderr. Exits 0 only if audio synthesis actually succeeded.
import { execFile } from "node:child_process";

const SCRIPT = String.raw`
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $env:DSH_TV_VOICE
if (-not $voice) {
  $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
  $zh = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like "zh-*" } | Select-Object -First 1
  if ($zh) { $voice = $zh.VoiceInfo.Name }
  elseif ($voices.Count -gt 0) { $voice = $voices[0].VoiceInfo.Name }
}
Write-Host ("selected voice: " + $voice)
if ($voice) { $synth.SelectVoice($voice) }
if ($env:DSH_TV_RATE) { $synth.Rate = [int]$env:DSH_TV_RATE }
$synth.Speak($env:DSH_TV_TEXT)
$synth.Dispose()
`;

execFile(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
  {
    windowsHide: true,
    timeout: 30000,
    env: {
      ...process.env,
      DSH_TV_TEXT: "语音提示插件验证成功，重启后任务完成时会播报",
      DSH_TV_VOICE: "",
      DSH_TV_RATE: "0"
    }
  },
  (error, stdout, stderr) => {
    if (stdout) console.log(stdout.trim());
    if (stderr) console.error(stderr.trim());
    if (error) {
      console.error("TTS FAILED:", error.message);
      process.exit(1);
    }
    console.log("TTS OK (exit 0, no errors)");
    process.exit(0);
  }
);
