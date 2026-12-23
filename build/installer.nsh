; 卸载时保留安装目录下的 data 账本目录，避免卸载误删历史账本与配置。
; electron-builder 默认会 RMDir /r $INSTDIR；这里用 customRemoveFiles 替换：
; 卸载前把 data 临时挪到同级目录，清完程序文件后再放回原位。

!macro customRemoveFiles
  StrCpy $R8 "$INSTDIR\data"
  StrCpy $R9 "$INSTDIR.data-preserve"
  RMDir /r "$R9"
  IfFileExists "$R8\*.*" 0 remove_all
    Rename "$R8" "$R9"
    MessageBox MB_OK|MB_ICONINFORMATION "卸载将保留账本数据目录：$INSTDIR\data。如需彻底删除，请在卸载后手动删除该文件夹。" /SD IDOK
  remove_all:
  RMDir /r "$INSTDIR"
  IfFileExists "$R9\*.*" 0 done
    CreateDirectory "$INSTDIR"
    Rename "$R9" "$INSTDIR\data"
  done:
!macroend