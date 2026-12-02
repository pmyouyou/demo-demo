!include "MUI2.nsh"
!include "LogicLib.nsh"

!define APPNAME "SmartPets"
!define APPVERSION "0.0.21"
!define PUBLISHER "Smart Pets"
!define EXENAME "SmartPets.exe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SmartPets"

Name "${APPNAME} ${APPVERSION}"
OutFile "build/SmartPets-Setup-${APPVERSION}.exe"
InstallDir "$LOCALAPPDATA\SmartPets"
InstallDirRegKey HKCU "${UNINSTKEY}" "InstallLocation"
RequestExecutionLevel user
Unicode true
SetCompressor /SOLID lzma

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "Install"
  SetOutPath "$INSTDIR"
  File "build/win-smartpets/SmartPets.exe"
  ${If} ${FileExists} "$INSTDIR\icons\*.*"
    RMDir /r "$INSTDIR\icons"
  ${EndIf}

  CreateDirectory "$SMPROGRAMS\SmartPets"
  CreateShortcut "$SMPROGRAMS\SmartPets\SmartPets.lnk" "$INSTDIR\${EXENAME}"
  CreateShortcut "$SMPROGRAMS\SmartPets\卸载 SmartPets.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\SmartPets.lnk" "$INSTDIR\${EXENAME}"

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Exec 'taskkill /F /IM "${EXENAME}"'
  Sleep 400
  Delete "$INSTDIR\${EXENAME}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  Delete "$DESKTOP\SmartPets.lnk"
  RMDir /r "$SMPROGRAMS\SmartPets"

  DeleteRegKey HKCU "${UNINSTKEY}"
  ; 用户配置与健康快照保留，重装不丢
SectionEnd
