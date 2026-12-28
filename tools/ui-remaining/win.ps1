param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('install', 'launch', 'activate', 'keys', 'paste', 'close', 'screenshot')]
  [string]$Action,

  [string]$Title = '',
  [string]$Text = '',
  [string]$Out = '',
  [string]$Vsix = '',
  [string]$UserDataDir = '',
  [string]$ExtensionsDir = '',
  [string]$CodeExe = '',
  [string]$CodeCmd = '',
  [int]$Port = 0,
  [string]$Distro = '',
  [string]$Workspace = '',
  [string]$StateDir = '',
  [int]$TimeoutMs = 30000
)

$ErrorActionPreference = 'Continue'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {
}

if ([string]::IsNullOrWhiteSpace($CodeExe)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_CODE_EXE)) {
    $CodeExe = $env:UI_REMAINING_CODE_EXE
  } else {
    $CodeExe = 'C:\Users\admin\AppData\Local\Programs\Microsoft VS Code\Code.exe'
  }
}

if ([string]::IsNullOrWhiteSpace($CodeCmd)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_CODE_CMD)) {
    $CodeCmd = $env:UI_REMAINING_CODE_CMD
  }
}
if ([string]::IsNullOrWhiteSpace($CodeCmd)) {
  $installDir = Split-Path -Parent $CodeExe
  $binCmd = Join-Path $installDir 'bin\code.cmd'
  $flatCmd = Join-Path $installDir 'code.cmd'
  if (Test-Path -LiteralPath $binCmd) {
    $CodeCmd = $binCmd
  } elseif (Test-Path -LiteralPath $flatCmd) {
    $CodeCmd = $flatCmd
  } else {
    $CodeCmd = $binCmd
  }
}

if ([string]::IsNullOrWhiteSpace($UserDataDir)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_PROFILE_WIN)) {
    $UserDataDir = $env:UI_REMAINING_PROFILE_WIN
  } else {
    $UserDataDir = 'C:\Users\admin\AppData\Local\Temp\ui-remaining-profile'
  }
}

if ([string]::IsNullOrWhiteSpace($ExtensionsDir)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_EXT_WIN)) {
    $ExtensionsDir = $env:UI_REMAINING_EXT_WIN
  } else {
    $ExtensionsDir = 'C:\Users\admin\AppData\Local\Temp\ui-remaining-ext'
  }
}

if ($Port -le 0) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_CDP_PORT)) {
    $envPort = 0
    if ([int]::TryParse($env:UI_REMAINING_CDP_PORT, [ref]$envPort) -and $envPort -gt 0) {
      $Port = $envPort
    }
  }
  if ($Port -le 0) {
    $Port = 9333
  }
}

if ([string]::IsNullOrWhiteSpace($Distro)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_DISTRO)) {
    $Distro = $env:UI_REMAINING_DISTRO
  } else {
    $Distro = 'WSLU2404'
  }
}

if ([string]::IsNullOrWhiteSpace($Workspace)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_WORKSPACE)) {
    $Workspace = $env:UI_REMAINING_WORKSPACE
  } else {
    $Workspace = '/tmp/opencode/ui-remaining/ui-remaining-workspace'
  }
}

if ([string]::IsNullOrWhiteSpace($StateDir)) {
  if (-not [string]::IsNullOrWhiteSpace($env:UI_REMAINING_STATE_DIR)) {
    $StateDir = $env:UI_REMAINING_STATE_DIR
  } else {
    $StateDir = '/tmp/opencode/ui-remaining/state'
  }
}

if (-not ('UiRemainingNative' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class UiRemainingNative {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

  public static void ForceForeground(IntPtr hWnd) {
    IntPtr fg = GetForegroundWindow();
    uint pid;
    uint targetThread = GetWindowThreadProcessId(hWnd, out pid);
    uint fgPid;
    uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
    // Do not restore/re-maximize when our window (or a native popup menu from
    // the same process, e.g. a stale-row context menu) already has focus; this
    // avoids dismissing native menus before SendKeys ENTER.
    if (fg == hWnd || (fgPid != 0 && fgPid == pid)) {
      if (-not IsZoomed(hWnd)) {
        ShowWindow(hWnd, 3);
      }
      return;
    }
    ShowWindow(hWnd, 9);
    ShowWindow(hWnd, 3);
    bool attached = false;
    if (fgThread != 0 && fgThread != targetThread) {
      attached = AttachThreadInput(fgThread, targetThread, true);
    }
    BringWindowToTop(hWnd);
    SetForegroundWindow(hWnd);
    if (attached) {
      AttachThreadInput(fgThread, targetThread, false);
    }
  }
}
"@
}

function Get-MatchingWindows {
  param([string]$Needle)
  if ([string]::IsNullOrWhiteSpace($Needle)) { return @() }
  $result = @()
  $procs = Get-Process -Name Code -ErrorAction SilentlyContinue
  foreach ($p in $procs) {
    try {
      if ($p.MainWindowHandle -eq [IntPtr]::Zero) { continue }
      $windowTitle = $p.MainWindowTitle
      if (-not [string]::IsNullOrEmpty($windowTitle) -and
          $windowTitle.IndexOf($Needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        $result += $p
      }
    } catch {
    }
  }
  return $result
}

function Wait-MatchingWindow {
  param([string]$Needle, [int]$TimeoutMs)
  $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(0, $TimeoutMs))
  while ($true) {
    $list = @(Get-MatchingWindows -Needle $Needle)
    if ($list.Count -gt 0) { return $list[0] }
    if ([DateTime]::UtcNow -ge $deadline) { return $null }
    Start-Sleep -Milliseconds 250
  }
}

function Quote-Argument {
  param([string]$Value)
  if ($Value -match '[\s"]') {
    return '"' + ($Value -replace '"', '\"') + '"'
  }
  return $Value
}

try {
  switch ($Action) {
    'install' {
      if ([string]::IsNullOrWhiteSpace($Vsix)) {
        Write-Output 'MISSING_VSIX_ARG'
        exit 2
      }
      if (-not (Test-Path -LiteralPath $CodeCmd)) {
        Write-Output "CODE_CMD_MISSING $CodeCmd"
        exit 3
      }
      $installArgs = @(
        '--user-data-dir', $UserDataDir,
        '--extensions-dir', $ExtensionsDir,
        '--install-extension', $Vsix,
        '--force'
      )
      & $CodeCmd @installArgs
      $exitCode = $LASTEXITCODE
      if ($exitCode -ne 0) {
        Write-Output "INSTALL_FAILED $exitCode"
        exit $exitCode
      }
      Write-Output "INSTALLED $Vsix"
      exit 0
    }

    'launch' {
      if (-not (Test-Path -LiteralPath $CodeExe)) {
        Write-Output "CODE_EXE_MISSING $CodeExe"
        exit 3
      }
      $env:WSLENV = 'XDG_STATE_HOME'
      $env:XDG_STATE_HOME = $StateDir
      $rawArgs = @(
        '--user-data-dir', $UserDataDir,
        '--extensions-dir', $ExtensionsDir,
        "--remote-debugging-port=$Port",
        '--disable-workspace-trust',
        '--new-window',
        '--remote', ('wsl+' + $Distro),
        $Workspace
      )
      $quoted = @()
      foreach ($arg in $rawArgs) {
        $quoted += (Quote-Argument ([string]$arg))
      }
      $argLine = $quoted -join ' '
      $proc = Start-Process -FilePath $CodeExe -ArgumentList $argLine -PassThru
      if ($null -eq $proc) {
        Write-Output 'LAUNCH_FAILED'
        exit 4
      }
      Write-Output ("LAUNCHED " + $proc.Id)
      exit 0
    }

    'activate' {
      if ([string]::IsNullOrWhiteSpace($Title)) {
        Write-Output 'MISSING_TITLE'
        exit 2
      }
      $p = Wait-MatchingWindow -Needle $Title -TimeoutMs $TimeoutMs
      if ($null -eq $p) {
        Write-Output 'NO_WINDOW'
        exit 1
      }
      [UiRemainingNative]::ForceForeground($p.MainWindowHandle)
      Start-Sleep -Milliseconds 500
      Write-Output ("ACTIVATED " + $p.Id + " " + $p.MainWindowTitle)
      exit 0
    }

    'keys' {
      if ([string]::IsNullOrWhiteSpace($Title)) {
        Write-Output 'MISSING_TITLE'
        exit 2
      }
      $p = Wait-MatchingWindow -Needle $Title -TimeoutMs $TimeoutMs
      if ($null -eq $p) {
        Write-Output 'NO_WINDOW'
        exit 1
      }
      [UiRemainingNative]::ForceForeground($p.MainWindowHandle)
      Start-Sleep -Milliseconds 300
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.SendKeys]::SendWait($Text)
      Start-Sleep -Milliseconds 250
      Write-Output 'KEYS_SENT'
      exit 0
    }

    'paste' {
      if ([string]::IsNullOrWhiteSpace($Title)) {
        Write-Output 'MISSING_TITLE'
        exit 2
      }
      $p = Wait-MatchingWindow -Needle $Title -TimeoutMs $TimeoutMs
      if ($null -eq $p) {
        Write-Output 'NO_WINDOW'
        exit 1
      }
      [UiRemainingNative]::ForceForeground($p.MainWindowHandle)
      Start-Sleep -Milliseconds 300
      Add-Type -AssemblyName System.Windows.Forms
      $clipboardSet = $false
      for ($i = 0; $i -lt 6; $i++) {
        try {
          [System.Windows.Forms.Clipboard]::SetText($Text)
          $clipboardSet = $true
          break
        } catch {
          Start-Sleep -Milliseconds 150
        }
      }
      if (-not $clipboardSet) {
        Write-Output 'CLIPBOARD_FAILED'
        exit 5
      }
      Start-Sleep -Milliseconds 150
      [System.Windows.Forms.SendKeys]::SendWait('^v')
      Start-Sleep -Milliseconds 250
      Write-Output 'PASTED'
      exit 0
    }

    'close' {
      if ([string]::IsNullOrWhiteSpace($Title)) {
        Write-Output 'MISSING_TITLE'
        exit 2
      }
      $procs = @(Get-MatchingWindows -Needle $Title)
      if ($procs.Count -eq 0) {
        Write-Output 'NO_WINDOW'
        exit 0
      }
      $windowPids = @()
      foreach ($p in $procs) {
        $windowPids += $p.Id
        try {
          [void]$p.CloseMainWindow()
        } catch {
        }
      }
      $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(0, $TimeoutMs))
      while ($true) {
        Start-Sleep -Milliseconds 300
        $remaining = @(Get-MatchingWindows -Needle $Title)
        if ($remaining.Count -eq 0) {
          $alive = @()
          while ([DateTime]::UtcNow -lt $deadline) {
            $alive = @()
            foreach ($windowPid in $windowPids) {
              $aliveProc = Get-Process -Id $windowPid -ErrorAction SilentlyContinue
              if ($null -ne $aliveProc) { $alive += $windowPid }
            }
            if ($alive.Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
          }
          if ($alive.Count -gt 0) {
            Write-Output ("CLOSED_LINGERING " + ($alive -join ","))
          } else {
            Write-Output ("CLOSED " + $procs.Count)
          }
          exit 0
        }
        if ([DateTime]::UtcNow -ge $deadline) {
          Write-Output ("TIMEOUT " + $remaining.Count)
          exit 1
        }
      }
    }

    'screenshot' {
      if ([string]::IsNullOrWhiteSpace($Out)) {
        Write-Output 'MISSING_OUT'
        exit 2
      }
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      $outDir = [System.IO.Path]::GetDirectoryName($Out)
      if (-not [string]::IsNullOrWhiteSpace($outDir)) {
        [void][System.IO.Directory]::CreateDirectory($outDir)
      }
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
      } finally {
        $g.Dispose()
        $bmp.Dispose()
      }
      Write-Output $Out
      exit 0
    }
  }
} catch {
  Write-Output ("ERROR " + $_.Exception.Message)
  exit 1
}
