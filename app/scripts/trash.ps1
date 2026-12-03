# 파일·폴더 하나를 Windows 휴지통으로 보낸다 (영구 삭제하지 않는다). 처음 세팅의 부서 지우기·되돌리기가 쓴다.
#   powershell -NoProfile -ExecutionPolicy Bypass -File trash.ps1 -Path <절대 경로>
param([Parameter(Mandatory = $true)][string]$Path)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName Microsoft.VisualBasic
$ui = [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs
$bin = [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
if (-not [System.IO.Path]::IsPathRooted($Path)) { [Console]::Error.WriteLine("절대 경로만 받는다: $Path"); exit 2 }
if (Test-Path -LiteralPath $Path -PathType Container) {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($Path, $ui, $bin)
} elseif (Test-Path -LiteralPath $Path -PathType Leaf) {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($Path, $ui, $bin)
} else {
  [Console]::Error.WriteLine("없는 경로: $Path"); exit 3
}
