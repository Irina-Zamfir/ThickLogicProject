# Plays the whole Sybil-defense demo story through the admin routes only (alin.md, "Done means").
#   powershell -File scripts/demo-story.ps1        (dev server must be running on :3000)
$ErrorActionPreference = "Stop"
$base = "http://localhost:3000"
$token = (Get-Content "$PSScriptRoot\..\.env.local" | Where-Object { $_ -match '^ADMIN_TOKEN=' }) -replace '^ADMIN_TOKEN=', ''
$admin = @{ "x-admin-token" = $token }

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }

Step "1. Reset: fresh demo network"
(Invoke-RestMethod -Method Post "$base/api/admin/demo/reset" -Headers $admin).log

Step "2. Run trust: SybilRank + open new flags"
$run = Invoke-RestMethod -Method Post "$base/api/admin/trust/run" -Headers $admin
$run.log
"opened flags: $($run.opened.Count)"

Step "3. Flags (members, bridges, deadline)"
$flags = (Invoke-RestMethod "$base/api/admin/flags" -Headers $admin).flags
foreach ($f in $flags) {
  "{0} accounts, status {1}, bridges: {2}" -f $f.members.Count, $f.status, (($f.bridges | ForEach-Object { "$($_.name) ($($_.public_id))" }) -join ", ")
}
$ring = $flags | Sort-Object { $_.members.Count } -Descending | Select-Object -First 1
$bridge = $ring.bridges[0]

Step "4. Force-resolve the AI ring flag"
$res = Invoke-RestMethod -Method Post "$base/api/admin/flags/$($ring.id)/resolve?force=1" -Headers $admin
"status: $($res.status), removed: $($res.removed.Count)"

Step "5. The bridge human's inbox ($($bridge.name), $($bridge.public_id))"
$inbox = Invoke-RestMethod "$base/api/me/notifications" -Headers @{ "x-demo-user" = $bridge.public_id }
$inbox.notifications | ForEach-Object { "- [$($_.type)] $($_.title): $($_.body)" }

Step "6. graph.json"
$g = Invoke-RestMethod "$base/graph.json"
"{0} nodes, {1} edges, {2} flagged, {3} bridge edges" -f $g.nodes.Count, $g.edges.Count, ($g.nodes | Where-Object flagged).Count, ($g.edges | Where-Object bridge).Count
