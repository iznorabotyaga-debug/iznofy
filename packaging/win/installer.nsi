Unicode True
!include "MUI2.nsh"

Name "IZNOFY"
OutFile "/home/user/installers/IZNOFY-Windows-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\IZNOFY"
InstallDirRegKey HKCU "Software\IZNOFY" "Install_Dir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "iznofy.ico"
!define MUI_UNICON "iznofy.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\IZNOFY.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить IZNOFY v7.3 (Офлайн-кэш • По вайбу ∞ • Аудиокниги)"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Russian"

VIProductVersion "7.5.1.0"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "ProductName" "IZNOFY Music"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "CompanyName" "IZNOFY Audio"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "FileDescription" "Установщик IZNOFY v7.5.1 (Импорт до 1488 треков)"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "FileVersion" "7.5.1.0"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "LegalCopyright" "IZNOFY"

Section "IZNOFY Desktop" SecMain
  ; Terminate any previous IZNOFY.exe engine so upgrade overwrite never fails on file lock!
  nsExec::ExecToStack 'taskkill /F /IM IZNOFY.exe /T'
  Sleep 450

  SetOutPath "$INSTDIR"
  File "IZNOFY.exe"
  File "iznofy.ico"

  WriteRegStr HKCU "Software\IZNOFY" "Install_Dir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "DisplayName" "IZNOFY — Minimal Glass • Весь YT Music"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "DisplayIcon" "$INSTDIR\iznofy.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "DisplayVersion" "6.0.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "Publisher" "IZNOFY Audio"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY" "NoRepair" 1

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\IZNOFY"
  CreateShortCut "$SMPROGRAMS\IZNOFY\IZNOFY.lnk" "$INSTDIR\IZNOFY.exe" "" "$INSTDIR\iznofy.ico" 0
  CreateShortCut "$SMPROGRAMS\IZNOFY\Удалить IZNOFY.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\iznofy.ico" 0
  CreateShortCut "$DESKTOP\IZNOFY.lnk" "$INSTDIR\IZNOFY.exe" "" "$INSTDIR\iznofy.ico" 0
SectionEnd

Section "Uninstall"
  nsExec::ExecToStack 'taskkill /F /IM IZNOFY.exe /T'
  Sleep 350
  Delete "$DESKTOP\IZNOFY.lnk"
  Delete "$SMPROGRAMS\IZNOFY\IZNOFY.lnk"
  Delete "$SMPROGRAMS\IZNOFY\Удалить IZNOFY.lnk"
  RMDir "$SMPROGRAMS\IZNOFY"
  Delete "$INSTDIR\IZNOFY.exe"
  Delete "$INSTDIR\iznofy.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IZNOFY"
  DeleteRegKey HKCU "Software\IZNOFY"
SectionEnd
