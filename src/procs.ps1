# Long-lived helper: prints all processes as one JSON line for each input line
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
while ($null -ne [Console]::In.ReadLine()) {
  try {
    $list = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, WorkingSetSize, KernelModeTime, UserModeTime, CreationDate | ForEach-Object {
      $created = if ($_.CreationDate) { [string]$_.CreationDate.Ticks } else { '' }
      , @([long]$_.ProcessId, [long]$_.ParentProcessId, $_.Name, [long]$_.WorkingSetSize, [long]($_.KernelModeTime + $_.UserModeTime), $created)
    }
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 3 @($list)))
  } catch {
    [Console]::Out.WriteLine('null')
  }
}
