# Run locally with PowerShell 7 and an authenticated Prized operator session.
$ErrorActionPreference = 'Stop'
$bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
$invite = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
$digest = '0x' + [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($invite))).ToLowerInvariant()
prized exec starfruit --cwd /home/pencari/code/agent-island -- .local/bin/node --env-file=.agent-island-data/starfruit-readonly.env scripts/manage-onboarding-invite.ts issue $digest
if ($LASTEXITCODE -ne 0) { throw 'Starfruit did not issue an onboarding invite.' }
Set-Clipboard -Value $invite
Write-Host 'Invite copied. Give it to your agent only when the onboarding guide asks for it.'
