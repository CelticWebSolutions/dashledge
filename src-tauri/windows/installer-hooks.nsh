; Hooks for Tauri's NSIS installer (bundle.windows.nsis.installerHooks).
;
; An update starts this installer with /P /UPDATE /R and then quits Dashledge
; (self_update.rs). Dashledge takes a few seconds to close its windows, collectors and
; WebView2. The installer's running-app check (CheckIfAppIsRunning) asks Restart Manager
; to close any copy still running, and aborts with "Failed to kill Dashledge" when that
; copy is already on its way out. So an update first waits, up to 30 seconds, until no
; process runs the installed edge-starter.exe. A copy still running after that, or one
; open during a plain install, goes to the usual check.

!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
    StrCpy $R9 0
    dashledge_wait_for_quit:
      StrCpy $R7 0
      !insertmacro RestartManager_StartSession $R8
      ${If} $R8 != ""
        !insertmacro RestartManager_RegisterFile $R8 "$INSTDIR\${MAINBINARYNAME}.exe"
        ${If} $0 = 0
          ; ERROR_MORE_DATA: some process still runs it.
          System::Call 'RSTRTMGR::RmGetList(p R8, *i .r1, *i .r2, p 0, *i .r3) i .r0'
          ${IfThen} $0 = ${ERROR_MORE_DATA} ${|} StrCpy $R7 1 ${|}
        ${EndIf}
        !insertmacro RestartManager_EndSession $R8
      ${EndIf}
      ${If} $R7 = 1
      ${AndIf} $R9 < 120
        Sleep 250
        IntOp $R9 $R9 + 1
        Goto dashledge_wait_for_quit
      ${EndIf}
  ${EndIf}
!macroend
