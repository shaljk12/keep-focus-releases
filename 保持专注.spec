# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, collect_submodules

webview_datas = collect_data_files('webview')
webview_binaries = collect_dynamic_libs('webview') + collect_dynamic_libs('clr_loader')
webview_hidden = (
    collect_submodules('webview')
    + collect_submodules('clr_loader')
    + collect_submodules('pythonnet')
    + ['pystray._win32', 'PIL._tkinter_finder', 'docx']
)

a = Analysis(
    ['main.py'],
    pathex=['.'],
    binaries=webview_binaries,
    datas=[
        ('data/app.ico', '.'),
        ('frontend/dist', 'web_dist'),
        *webview_datas,
    ],
    hiddenimports=webview_hidden,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        'PySide6',
        'PyQt5',
        'PyQt6',
        'shiboken6',
        'tkinter',
        'matplotlib',
        'numpy',
        'scipy',
        'pandas',
    ],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='保持专注',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=['data/app.ico'],
)
