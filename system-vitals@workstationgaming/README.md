# System Vitals

Your PC's vital signs in the panel: CPU, GPU, VRAM, RAM and drive temperature, readable at a glance.
Each reading turns **yellow** when it's getting close to its limit and **red** when it's there,
so you notice heat or a full graphics card before it becomes a crash.

Made by [Workstation Gaming](https://workstationgaming.com). Free, no tracking, no network access.

## What it shows

| Reading | On by default | Default warning / critical |
|---|---|---|
| CPU usage | yes | 85% / 95% |
| CPU temperature | yes | 75 °C / 85 °C |
| GPU usage | yes | 85% / 95% |
| GPU temperature | yes | 78 °C / 85 °C |
| VRAM used | yes | 80% / 95% |
| RAM used | yes | 80% / 90% |
| Drive temperature (NVMe) | yes | 65 °C / 75 °C |
| Swap used | no | 25% / 60% |
| Drive full | only when it gets close | 85% / 95% |
| Download / upload speed | no | — |

Hover over the applet for details (exact memory amounts, GPU power draw, free space).
Click it to open your system monitor.

## Make it yours

Right-click the applet and choose **Configure**:

- **Readings:** turn each reading on or off.
- **Warnings:** set your own yellow and red points for every reading.
- **Look:** full, short or numbers-only labels; °C or °F; your own font; your own colors;
  colored text or a colored badge; bold or blinking for critical readings; spacing.
- **Behavior:** update speed, and what clicking it opens.

## Hardware support

- **CPU temperature:** Intel (coretemp), AMD (k10temp / zenpower).
- **GPU:** NVIDIA via `nvidia-smi` (installed with the NVIDIA driver); AMD read directly from the kernel.
  Intel graphics have no usage reading, so GPU items stay hidden.
- **Drive temperature:** first NVMe SSD. SATA drives appear if the `drivetemp` kernel module is loaded
  (`sudo modprobe drivetemp`).

Anything your hardware can't report is simply hidden.

## Install

Right-click the panel, choose **Applets**, open the **Download** tab, search for **System Vitals**
and install it. Then add it to your panel from the **Manage** tab.
