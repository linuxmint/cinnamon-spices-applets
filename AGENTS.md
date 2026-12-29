# Notes for coding agents

This repository holds third-party applets for the Cinnamon desktop. Each one lives in its own folder, laid out as `UUID/files/UUID/`.

Before writing or changing a spice:

1. Read `README.md` for the layout and the rules, and `.github/copilot-instructions.md` for what review checks. Treat those checks as requirements for the code you write.
2. Read `.github/instructions/cinnamon-api.instructions.md`, which lists what Cinnamon already provides.
3. Use what Cinnamon provides. A spice runs inside the Cinnamon process, so every helper, manager, proxy or wrapper it brings adds to Cinnamon's startup time and memory. Before writing one, search Cinnamon's own code in `/usr/share/cinnamon/js/ui` and `/usr/share/cinnamon/js/misc`, and look at the stock applets in `/usr/share/cinnamon/applets` for how it is used. If Cinnamon is not installed, the same code is at https://github.com/linuxmint/cinnamon/tree/master/js. The libraries Cinnamon runs with (Muffin, cinnamon-desktop, XApp) count too; the list above says where to look them up.
4. Only change files inside the spice's own folder.
5. Check your work with `./validate-spice UUID`, and try it with `./test-spice UUID`.
