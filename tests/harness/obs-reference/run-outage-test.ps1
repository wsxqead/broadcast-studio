# Single-RTMP outage/reconnect test against the unmodified OBS build:
# streams to local MediaMTX, kills the server 25 s after the stream starts,
# restarts it at 40 s, and pulls the stream back from the server before the
# outage and after reconnecting.
param([string] $RunName = 'outage-1080p60-nvenc')
. "$PSScriptRoot\..\harness-env.ps1"

$out = Join-Path $TestRoot "runs\$RunName"
New-Item -ItemType Directory -Force $out | Out-Null
$runner = Join-Path $PSScriptRoot 'run-obs-test.ps1'

$job = Start-Job -ScriptBlock {
	param($runner, $name)
	& $runner -Mode outage -ObsProfile 'BS-1080p60-nvenc' -RunName $name -WithServer -OutageAtS 25 -RestoreAtS 40 -TimeoutS 160
} -ArgumentList $runner, $RunName

function Pull([string]$name) {
	$api = try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:9997/v3/paths/get/live/bs-test-a').Content } catch { "api error: $($_.Exception.Message)" }
	$api | Out-File -Encoding utf8 (Join-Path $out "api-$name.json")
	& $Ffmpeg -hide_banner -loglevel error -y -rw_timeout 5000000 -i 'rtmp://127.0.0.1:1935/live/bs-test-a' -t 5 -c copy (Join-Path $out "pulled-$name.flv")
	"pull $name exit=$LASTEXITCODE"
	& $Ffprobe -v error -show_entries stream=codec_name,width,height,sample_rate:format=duration -of compact=p=0 (Join-Path $out "pulled-$name.flv")
}

# stream starts ~5 s after launch (OBS startup + harness t=2)
Start-Sleep -Seconds 15
Pull 'before-outage'
Start-Sleep -Seconds 45
Pull 'after-reconnect'

Wait-Job $job | Out-Null
Receive-Job $job
Remove-Job $job
