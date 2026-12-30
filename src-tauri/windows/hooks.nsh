; 发布者改名后，安装位置记录的注册表键也跟着变。
; 升级旧版时，从旧键读回原来的安装位置，避免装出第二份。
!define DOCBOX_OLD_MANU "Software\FNT · www.fornowtoday.com"
!define DOCBOX_OLD_KEY "${DOCBOX_OLD_MANU}\DocBox 纸间文档盒"
!define DOCBOX_NEW_KEY "Software\青山又\DocBox 纸间文档盒"
!define MUI_CUSTOMFUNCTION_GUIINIT DocBoxRestoreLocation

!macro DOCBOX_RESTORE_LOCATION
  Push $0
  Push $1
  ReadRegStr $0 HKCU "${DOCBOX_NEW_KEY}" ""
  ReadRegStr $1 HKCU "${DOCBOX_OLD_KEY}" ""
  ${If} $0 == ""
  ${AndIf} $1 != ""
  ${AndIf} $INSTDIR == "$LOCALAPPDATA\DocBox 纸间文档盒"
    StrCpy $INSTDIR $1
    WriteRegStr HKCU "${DOCBOX_NEW_KEY}" "" $1
  ${EndIf}
  Pop $1
  Pop $0
!macroend

Function DocBoxRestoreLocation
  !insertmacro DOCBOX_RESTORE_LOCATION
FunctionEnd

; 静默安装没有界面，在复制文件前再读一次。
!macro NSIS_HOOK_PREINSTALL
  ${If} ${Silent}
    !insertmacro DOCBOX_RESTORE_LOCATION
    SetOutPath $INSTDIR
    RMDir "$LOCALAPPDATA\DocBox 纸间文档盒" ; 只会删掉空文件夹
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DeleteRegKey HKCU "${DOCBOX_OLD_KEY}"
  DeleteRegKey /ifempty HKCU "${DOCBOX_OLD_MANU}"
!macroend
