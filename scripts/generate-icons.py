#!/usr/bin/env python3
"""Generate platform icon assets from the 1024x1024 source images.

Linux (freedesktop hicolor icon theme):
  packaging/linux/icons/flow-<size>x<size>.png for the standard hicolor sizes.

Windows:
  packaging/windows/flow.ico with the standard 16-256 px frames.
  The .ico is embedded into the Windows executable by scripts/winicon-gen main.go
  (resource group icon id 3, which Wails loads for dialogs).

macOS:
  packaging is generated on macOS by scripts/build-package-macos.sh with sips +
  iconutil from frontend/src/assets/flow_logo_macos.png (1024x1024 source,
  16/32/128/256/512 @1x and @2x .icns set).

Requires Pillow (PIL).
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
LINUX_SOURCE = ROOT / "frontend/src/assets/flow_logo_linux.png"
WINDOWS_SOURCE = LINUX_SOURCE
LINUX_SIZES = [16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512]
WINDOWS_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def generate_linux_icons() -> None:
    out_dir = ROOT / "packaging/linux/icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    with Image.open(LINUX_SOURCE).convert("RGBA") as source:
        for size in LINUX_SIZES:
            icon = source.resize((size, size), Image.Resampling.LANCZOS)
            icon.save(out_dir / f"flow-{size}x{size}.png", format="PNG")


def generate_windows_icon() -> None:
    out_dir = ROOT / "packaging/windows"
    out_dir.mkdir(parents=True, exist_ok=True)
    with Image.open(WINDOWS_SOURCE).convert("RGBA") as source:
        source.save(
            out_dir / "flow.ico",
            format="ICO",
            sizes=[(size, size) for size in WINDOWS_SIZES],
        )


if __name__ == "__main__":
    generate_linux_icons()
    generate_windows_icon()
    print("Generated Linux hicolor PNGs and Windows flow.ico")
