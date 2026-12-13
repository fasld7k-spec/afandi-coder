/**
 * The scripts the test machines run (shared/machines.ts says what for).
 *
 * MACHINE_PS1 runs on Windows (This PC, and SSH machines whose shell is Windows PowerShell 5.1): it is
 * copied over as a file with scp and run with `-File`, never inlined, so no quote has to survive cmd or
 * PowerShell on the way. Its one argument is base64 JSON (shared/machines.ts encodeArg).
 * MACHINE_SH runs on Linux, piped to `sh -s`.
 *
 * Every mode prints one line of JSON. Safety lives in the scripts too, not only in the app:
 *  - kill re-reads the candidates itself and stops only processes of the connecting user that run
 *    from an agreed folder, never another user's;
 *  - cleaning walks the folder by hand and never follows a junction or link out of it, removes only
 *    files older than the cut-off, and never removes the folder itself;
 *  - the temp clean touches only the connecting user's own temp folder, inside their profile.
 *
 * Plain text in String.raw: no backtick and no dollar-brace inside.
 */

export const MACHINE_PS1 = String.raw`param([string]$Mode = 'probe', [string]$Arg = '')
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch {}
$a = $null
if ($Arg) { try { $a = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Arg)) | ConvertFrom-Json } catch { $a = $null } }

function Out-Result($o) { Write-Output ($o | ConvertTo-Json -Depth 6 -Compress) }

function Get-Folders($list) {
  $out = @()
  foreach ($f in @($list)) { $s = ([string]$f).Trim().Replace('/', '\').TrimEnd('\'); if ($s.Length -ge 4) { $out += $s } }
  return ,$out
}

function Test-InPath([string]$p, $folders) {
  if (-not $p) { return $false }
  $q = $p.Replace('/', '\').ToLowerInvariant()
  foreach ($f in $folders) { $g = $f.ToLowerInvariant(); if ($q -eq $g -or $q.StartsWith($g + '\')) { return $true } }
  return $false
}

function Test-InCommand([string]$c, $folders) {
  if (-not $c) { return $false }
  $q = $c.Replace('/', '\')
  foreach ($f in $folders) { if ($q -match ('(?i)' + [regex]::Escape($f) + '(\\|"|''|\s|$)')) { return $true } }
  return $false
}

function Get-Probe {
  $os = Get-CimInstance Win32_OperatingSystem
  $cs = Get-CimInstance Win32_ComputerSystem
  $cpus = @(Get-CimInstance Win32_Processor)
  $load = [int](($cpus | Measure-Object -Property LoadPercentage -Average).Average)
  $disks = @(Get-CimInstance Win32_LogicalDisk | Where-Object { ($_.DriveType -eq 3 -or $_.DriveType -eq 2) -and $_.Size -gt 0 } | ForEach-Object {
    @{ name = [string]$_.DeviceID; label = [string]$_.VolumeName; total = [double]$_.Size; free = [double]$_.FreeSpace } })
  # AdapterRAM stops at 4 GB; the driver's own qwMemorySize, where there is one, is the real size.
  $vramOf = @{}
  foreach ($k in @(Get-ItemProperty 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*')) {
    if ($k.DriverDesc -and $k.'HardwareInformation.qwMemorySize') { $vramOf[[string]$k.DriverDesc] = [double]$k.'HardwareInformation.qwMemorySize' }
  }
  $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
    $v = [double]$_.AdapterRAM
    if ($vramOf.ContainsKey([string]$_.Name)) { $v = $vramOf[[string]$_.Name] }
    @{ name = [string]$_.Name; vram = $v } })
  $top = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 8 | ForEach-Object { @{ name = [string]$_.ProcessName; pid = [int]$_.Id; mem = [double]$_.WorkingSet64 } })
  $users = @()
  try {
    $lines = @(quser 2>$null)
    if ($lines.Count -gt 1) { $users = @($lines | Select-Object -Skip 1 | ForEach-Object { (($_.Trim()) -replace '^>', '') -split '\s+' | Select-Object -First 1 }) }
  } catch {}
  $cores = ($cpus | Measure-Object -Property NumberOfCores -Sum).Sum
  $threads = ($cpus | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
  $up = 0
  try { $up = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds } catch {}
  return @{
    ok = $true; os = 'windows'; osName = [string]$os.Caption; host = [string]$env:COMPUTERNAME
    user = ([string]$env:USERDOMAIN + '\' + [string]$env:USERNAME); model = ([string]$cs.Manufacturer + ' ' + [string]$cs.Model).Trim()
    cpu = @{ model = ([string]$cpus[0].Name).Trim(); sockets = $cpus.Count; cores = [int]$cores; threads = [int]$threads; load = $load }
    mem = @{ total = [double]$os.TotalVisibleMemorySize * 1024; free = [double]$os.FreePhysicalMemory * 1024 }
    disks = $disks; gpus = $gpus; top = $top; users = $users; uptime = $up
  }
}

# The connecting user's processes that run from an agreed folder (by their program or their command line).
function Get-Candidates($folders, $exclude) {
  $me = ([string]$env:USERNAME).ToLowerInvariant()
  $skip = @($PID)
  try { $skip += [int](Get-CimInstance Win32_Process -Filter ('ProcessId=' + $PID)).ParentProcessId } catch {}
  foreach ($e in @($exclude)) { try { $skip += [int]$e } catch {} }
  $rows = @()
  foreach ($p in @(Get-CimInstance Win32_Process)) {
    $id = [int]$p.ProcessId
    if ($skip -contains $id) { continue }
    if (-not ((Test-InPath ([string]$p.ExecutablePath) $folders) -or (Test-InCommand ([string]$p.CommandLine) $folders))) { continue }
    $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner
    if (-not $o -or ([string]$o.User).ToLowerInvariant() -ne $me) { continue }
    $cpu = 0
    try { $cpu = [math]::Round((Get-Process -Id $id).TotalProcessorTime.TotalSeconds, 1) } catch {}
    $started = ''
    try { $started = $p.CreationDate.ToUniversalTime().ToString('o') } catch {}
    $cmd = [string]$p.CommandLine
    if ($cmd.Length -gt 400) { $cmd = $cmd.Substring(0, 400) + '...' }
    $rows += @{ pid = $id; name = [string]$p.Name; cmd = $cmd; started = $started; mem = [double]$p.WorkingSetSize; cpu = $cpu }
  }
  return ,$rows
}

# Walk a folder by hand: never into a junction or link, files older than the cut-off only.
function Invoke-Walk([IO.DirectoryInfo]$d, [datetime]$cutoff, [bool]$dry, $acc) {
  if ((Get-Date) -gt $acc.deadline) { $acc.partial = $true; return }
  $items = @()
  try { $items = $d.GetFileSystemInfos() } catch { $acc.failed++; return }
  foreach ($i in $items) {
    if (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $acc.links++; continue }
    if ($i -is [IO.DirectoryInfo]) {
      Invoke-Walk $i $cutoff $dry $acc
      if (-not $dry -and $i.CreationTime -lt $cutoff) { try { if (@($i.GetFileSystemInfos()).Count -eq 0) { $i.Delete() } } catch {} }
      continue
    }
    if ($i.LastWriteTime -ge $cutoff) { $acc.recent++; continue }
    $acc.files++; $acc.bytes += [double]$i.Length
    if (-not $dry) {
      try { if ($i.IsReadOnly) { $i.IsReadOnly = $false }; $len = [double]$i.Length; $i.Delete(); $acc.deleted++; $acc.freed += $len } catch { $acc.failed++ }
    }
  }
}

function New-Acc([int]$seconds) {
  return @{ files = 0; bytes = 0.0; deleted = 0; freed = 0.0; failed = 0; recent = 0; links = 0; partial = $false; deadline = (Get-Date).AddSeconds($seconds) }
}

function Get-CleanResult([string]$folder, [datetime]$cutoff, [bool]$dry, [int]$seconds) {
  $acc = New-Acc $seconds
  $exists = Test-Path -LiteralPath $folder -PathType Container
  if ($exists) {
    $root = New-Object IO.DirectoryInfo $folder
    if (($root.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $root = New-Object IO.DirectoryInfo ((Get-Item -LiteralPath $folder).Target | Select-Object -First 1) }
    if ($root -and $root.Exists) { Invoke-Walk $root $cutoff $dry $acc }
  }
  return @{ folder = $folder; exists = $exists; files = $acc.files; bytes = $acc.bytes; deleted = $acc.deleted; freed = $acc.freed; failed = $acc.failed; recent = $acc.recent; links = $acc.links; partial = $acc.partial }
}

$memSrc = @'
using System;
using System.Runtime.InteropServices;
public static class AfandiMem {
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct TP { public int Count; public long Luid; public int Attr; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr h, uint acc, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string sys, string name, out long luid);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr tok, bool dis, ref TP ns, int len, IntPtr prev, IntPtr rl);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int cls, ref int info, int len);
  public static int Purge() {
    IntPtr tok;
    if (!OpenProcessToken(GetCurrentProcess(), 0x28, out tok)) return -1;
    TP tp = new TP(); tp.Count = 1; tp.Attr = 2;
    long luid;
    if (!LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", out luid)) return -2;
    tp.Luid = luid;
    if (!AdjustTokenPrivileges(tok, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero)) return -3;
    if (Marshal.GetLastWin32Error() != 0) return -4;
    int cmd = 4;
    return NtSetSystemInformation(80, ref cmd, 4);
  }
}
'@

try {
  switch ($Mode) {
    'probe' {
      # Older copies of this script that the app left in ~/.afandi: only files with this script's own name pattern.
      try {
        $here = Split-Path -Parent $PSCommandPath
        if ((Split-Path -Leaf $here) -eq '.afandi') {
          foreach ($f in @(Get-ChildItem -LiteralPath $here -Filter 'afandi-machine-*.ps1')) { if ($f.FullName -ne $PSCommandPath) { [IO.File]::Delete($f.FullName) } }
        }
      } catch {}
      Out-Result (Get-Probe)
    }
    'procs' {
      $folders = Get-Folders $a.folders
      if ($folders.Count -eq 0) { Out-Result @{ ok = $false; error = 'no agreed folders' }; break }
      Out-Result @{ ok = $true; user = [string]$env:USERNAME; procs = (Get-Candidates $folders $a.exclude) }
    }
    'kill' {
      $folders = Get-Folders $a.folders
      if ($folders.Count -eq 0) { Out-Result @{ ok = $false; error = 'no agreed folders' }; break }
      $allowed = @((Get-Candidates $folders $a.exclude) | ForEach-Object { [int]$_.pid })
      $killed = @(); $refused = @(); $failed = @()
      foreach ($x in @($a.pids)) {
        $id = [int]$x
        if ($allowed -notcontains $id) { $refused += $id; continue }
        & taskkill.exe /PID $id /T /F 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) { $killed += $id } else { $failed += $id }
      }
      Out-Result @{ ok = $true; killed = $killed; refused = $refused; failed = $failed }
    }
    'cleanTemp' {
      $tmp = [IO.Path]::GetTempPath().TrimEnd('\')
      $prof = ([string]$env:USERPROFILE).TrimEnd('\')
      if (-not $prof -or -not $tmp.ToLowerInvariant().StartsWith($prof.ToLowerInvariant() + '\')) { Out-Result @{ ok = $false; error = ('temp folder is not inside the user profile: ' + $tmp) }; break }
      $cutoff = (Get-Date).AddHours(-[double]$a.hours)
      Out-Result @{ ok = $true; dryRun = [bool]$a.dryRun; hours = $a.hours; results = @(Get-CleanResult $tmp $cutoff ([bool]$a.dryRun) 200) }
    }
    'cleanFolders' {
      $folders = Get-Folders $a.folders
      $cutoff = (Get-Date).AddHours(-[double]$a.hours)
      $res = @()
      $each = [int][math]::Max(20, 200 / [math]::Max(1, $folders.Count))
      foreach ($f in $folders) { $res += Get-CleanResult $f $cutoff ([bool]$a.dryRun) $each }
      Out-Result @{ ok = $true; dryRun = [bool]$a.dryRun; hours = $a.hours; results = $res }
    }
    'diskUsage' {
      $folders = Get-Folders $a.folders
      $res = @()
      $budget = (Get-Date).AddSeconds(200)
      foreach ($f in $folders) {
        $children = @()
        $partial = $false
        if (Test-Path -LiteralPath $f -PathType Container) {
          foreach ($c in @((New-Object IO.DirectoryInfo $f).GetFileSystemInfos())) {
            if ((Get-Date) -gt $budget) { $partial = $true; break }
            if (($c.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $children += @{ name = $c.Name; bytes = 0; files = 0; link = $true }; continue }
            if ($c -is [IO.DirectoryInfo]) {
              $acc = New-Acc ([int][math]::Max(1, ($budget - (Get-Date)).TotalSeconds))
              Invoke-Walk $c ([datetime]::MaxValue) $true $acc
              if ($acc.partial) { $partial = $true }
              $children += @{ name = $c.Name; bytes = $acc.bytes; files = $acc.files; dir = $true }
            } else { $children += @{ name = $c.Name; bytes = [double]$c.Length; files = 1 } }
          }
          $res += @{ folder = $f; exists = $true; partial = $partial; children = @($children | Sort-Object { -$_.bytes } | Select-Object -First 25) }
        } else { $res += @{ folder = $f; exists = $false; partial = $false; children = @() } }
      }
      Out-Result @{ ok = $true; results = $res }
    }
    'purgeStandby' {
      $before = [double](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1024
      $code = -9
      try { Add-Type -TypeDefinition $memSrc -ErrorAction Stop; $code = [AfandiMem]::Purge() } catch { $code = -8 }
      Start-Sleep -Milliseconds 500
      $after = [double](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1024
      Out-Result @{ ok = ($code -eq 0); code = $code; before = $before; after = $after; error = $(if ($code -eq 0) { '' } elseif ($code -eq -4 -or $code -eq -1073741727) { 'not allowed: needs an elevated administrator' } else { 'failed with code ' + $code }) }
    }
    'custom' {
      $sb = [ScriptBlock]::Create([string]$a.command)
      $ErrorActionPreference = 'Continue'
      $out = & $sb 2>&1 | Out-String -Width 220
      $code = $LASTEXITCODE
      if ($out.Length -gt 60000) { $out = $out.Substring($out.Length - 60000) }
      Out-Result @{ ok = $true; output = $out; code = $code }
    }
    default { Out-Result @{ ok = $false; error = ('unknown mode ' + $Mode) } }
  }
} catch {
  Out-Result @{ ok = $false; error = ([string]$_.Exception.Message) }
}
`;

export const MACHINE_SH = String.raw`#!/bin/sh
# Afandi Coder: test machine script for Linux. Usage: sh -s -- <mode> <base64 json>
MODE="$1"; ARG="$2"
je() { printf '%s' "$1" | tr -d '\000-\010\013-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | awk 'BEGIN{ORS=""} NR>1{print "\\n"} {gsub(/\t/,"\\t"); print}'; }
cpu_sample() { awk '/^cpu /{print $2+$3+$4+$5+$6+$7+$8, $5+$6}' /proc/stat; }
probe() {
  osname=$( (. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME") )
  [ -z "$osname" ] && osname=$(uname -sr)
  model=$(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2- | sed 's/^ *//')
  threads=$(grep -c '^processor' /proc/cpuinfo 2>/dev/null)
  cores=$(awk -F: '/physical id/{p=$2} /core id/{print p":"$2}' /proc/cpuinfo 2>/dev/null | sort -u | wc -l)
  [ "$cores" -eq 0 ] && cores=$threads
  sockets=$(grep 'physical id' /proc/cpuinfo 2>/dev/null | sort -u | wc -l)
  [ "$sockets" -eq 0 ] && sockets=1
  s1=$(cpu_sample); sleep 0.5; s2=$(cpu_sample)
  load=$(echo "$s1 $s2" | awk '{dt=$3-$1; di=$4-$2; if (dt>0) printf "%d", (dt-di)*100/dt; else print 0}')
  mt=$(awk '/^MemTotal:/{print $2*1024}' /proc/meminfo)
  ma=$(awk '/^MemAvailable:/{print $2*1024}' /proc/meminfo)
  disks=$(df -P -B1 -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null | awk 'NR>1 && $2>0 {gsub(/"/,"",$6); printf "%s{\"name\":\"%s\",\"total\":%s,\"free\":%s}", (n++?",":""), $6, $2, $4}')
  gpus=""
  if command -v nvidia-smi >/dev/null 2>&1; then
    gpus=$(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null | awk -F', ' '{gsub(/"/,"",$1); printf "%s{\"name\":\"%s\",\"vram\":%d}", (n++?",":""), $1, $2*1048576}')
  elif command -v lspci >/dev/null 2>&1; then
    gpus=$(lspci 2>/dev/null | grep -Ei 'vga|3d controller' | cut -d: -f3- | sed 's/^ *//' | awk '{gsub(/"/,""); printf "%s{\"name\":\"%s\"}", (n++?",":""), $0}')
  fi
  top=$(ps -eo pid,rss,comm --sort=-rss 2>/dev/null | awk 'NR>1 && NR<10 {gsub(/"/,"",$3); printf "%s{\"name\":\"%s\",\"pid\":%d,\"mem\":%d}", (n++?",":""), $3, $1, $2*1024}')
  users=$(who 2>/dev/null | awk '{print $1}' | sort -u | awk '{printf "%s\"%s\"", (n++?",":""), $1}')
  up=$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null)
  [ -z "$mt" ] && mt=0; [ -z "$ma" ] && ma=0; [ -z "$up" ] && up=0
  printf '{"ok":true,"os":"linux","osName":"%s","host":"%s","user":"%s","cpu":{"model":"%s","sockets":%d,"cores":%d,"threads":%d,"load":%d},"mem":{"total":%s,"free":%s},"disks":[%s],"gpus":[%s],"top":[%s],"users":[%s],"uptime":%s}\n' \
    "$(je "$osname")" "$(je "$(hostname)")" "$(je "$(id -un)")" "$(je "$model")" "$sockets" "$cores" "$threads" "$load" "$mt" "$ma" "$disks" "$gpus" "$top" "$users" "$up"
}
case "$MODE" in
  probe) probe ;;
  custom)
    cmd=$(printf '%s' "$ARG" | base64 -d 2>/dev/null)
    out=$(sh -c "$cmd" 2>&1 | tail -c 60000); code=$?
    printf '{"ok":true,"output":"%s","code":%d}\n' "$(je "$out")" "$code" ;;
  diskUsage)
    printf '{"ok":true,"results":[]}\n' ;;
  *) printf '{"ok":false,"error":"not available on Linux yet: %s"}\n' "$(je "$MODE")" ;;
esac
`;

/** A short stable name part for a script's text, so a changed script is copied again under a new name. */
export function scriptHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
