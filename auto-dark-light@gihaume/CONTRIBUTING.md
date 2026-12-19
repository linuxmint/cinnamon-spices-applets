# Contributing

<!-- TOC -->

- [1. Prerequisites](#1-prerequisites)
  - [1.1. Optional](#11-optional)
- [2. Workflow](#2-workflow)
- [3. Workspace](#3-workspace)
  - [3.1. Folders](#31-folders)
  - [3.2. Imports](#32-imports)
- [4. Style](#4-style)
- [5. Testing](#5-testing)
  - [5.1. Automatic](#51-automatic)
  - [5.2. Manual](#52-manual)
- [6. Submitting](#6-submitting)
- [7. Dependencies](#7-dependencies)
  - [7.1. npm packages](#71-npm-packages)
  - [7.2. Node.js](#72-nodejs)
  - [7.3. tzdata](#73-tzdata)
- [8. Type checking for Python GTK widgets](#8-type-checking-for-python-gtk-widgets)
  - [8.1. Installation](#81-installation)
  - [8.2. Setting up in VS Code](#82-setting-up-in-vs-code)

<!-- /TOC -->

## 1. Prerequisites

- [pnpm](https://pnpm.io/installation#on-posix-systems)
- `intltool` for updating the translation files:
  - On Debian-based systems:
    ```shell
    sudo apt install intltool
    ```

### 1.1. Optional

- [Visual Studio Code](https://code.visualstudio.com)
  - With the extensions in [`.vscode/extensions.json`](./.vscode/extensions.json).
- [Poedit](https://poedit.net) for translating with a GUI:
  - On Debian-based systems:
    ```shell
    sudo apt install poedit
    ```

## 2. Workflow

- Create a symbolic link pointing to the runtime files' folder and add it in your user applets folder:
  ```shell
  ln -s \
      <path_to_this_folder>/files/auto-dark-light@gihaume \
      ~/.local/share/cinnamon/applets/auto-dark-light@gihaume
  ```
  - Alternatively, it can be created with Nemo by drag-and-dropping the folder while holding `Ctrl`+`Shift`.
- Install Node.js dependencies:
  ```shell
  pnpm i
  ```
- Modify source files in `src` as wanted.
  - To get the correct inline type checking in real-time in VS Code, use the workspace TypeScript version:
    - VS Code prompts for it, as set in [`.vscode/settings.json`](./.vscode/settings.json),
    - otherwise, open a `.ts` file or `tsconfig.json` in the editor and use the command palette (`Ctrl`+`Shift`+`P`) to select `TypeScript: Select TypeScript Version...` and choose `Use Workspace Version`.
- Launch the TypeScript compilation and the Rollup bundling:
  ```shell
  pnpm build
  ```
  - Alternatively, `pnpm build:watch` keeps running and rebuilds incrementally on each file change.
    - Note that it does not update `applet.js`, which only a later `pnpm build` will.
- Reload the applet, most simply by resetting Cinnamon with `Ctrl`+`Alt`+`Esc`, and test the new version.
  - If needed, debug with:
    - Looking Glass logs (`Alt`+`F2`, type `lg`, `Enter`),
    - `~/.xsession-errors` logs file.

## 3. Workspace

### 3.1. Folders

- `src`: code to compile with TypeScript
  - `_applet`: applet-specific wiring
    - `_app`: reactive shell forming the whole app, testable without UI
      - `_core`: functional core of platform-agnostic computations
  - `_platform`: system adapters, as minimal primitives
- `build`: TypeScript compilation output, to be bundled by Rollup into the distributed files
- `files/auto-dark-light@gihaume`: distributed files, to be run by Cinnamon
  - `applet.js`: entry point, copied from the compilation output
  - `_applet.js`: ES module of the compilation output, bundled by Rollup
  - `po`: translations, synced with the other distributed files by `pnpm translate`
  - the rest: written by hand in place
- `scripts`: development tools
- `assets`: source files of published resources
- `patches`: fixes to dependencies
- `doc`: design and integration rationale

### 3.2. Imports

- Relative imports never go up the tree.
  - A `_` prefix marks a file or folder as private: nothing outside its parent folder imports it.
- `@platform` is a global alias, meant to be imported from anywhere.

## 4. Style

- The formatting is enforced by [Prettier](https://prettier.io), as configured in [`.prettierrc.json`](./.prettierrc.json) and [`.editorconfig`](./.editorconfig):
  - VS Code formats on save, as set in [`.vscode/settings.json`](./.vscode/settings.json).
  - `pnpm format` formats all the source files.
- [SRP](https://en.wikipedia.org/wiki/Single-responsibility_principle) and [KISS](https://en.wikipedia.org/wiki/KISS_principle).
- Classes:
  - Only [ES6](https://en.wikipedia.org/wiki/ECMAScript_version_history#ES6).
  - Named as an actor (`-or`/`-er` suffix) or an object, in `Capitalized_snake_case`.
  - If a class would be invariant (static methods only), a module should be considered instead.
- Modules are named after their general concept.
- Variables and functions names are explicit (mostly never abbreviated) and in `snake_case`.
- Values fixed for the whole run, whether written in the code or read once from the system, are in `UPPER_SNAKE_CASE`.
- Functions are named as an action (imperative verb), other variables as data.
- Private symbols are prefixed with `_`.
- Callbacks: `void` or nothing for a single-expression body, braces otherwise.

## 5. Testing

### 5.1. Automatic

- Run all unit and integration tests:
  ```shell
  pnpm test
  ```
  - Alternatively, `pnpm test:watch` keeps running and reruns the tests on each file change.
  - The VS Code extension [Vitest](vscode:extension/vitest.explorer) can also be used, offering more granular control and convenience.

### 5.2. Manual

Check the `*.test.js` files in the [`_platform`](./src/_platform) folder and run them manually according to the instructions in their header comments.

## 6. Submitting

Before any pull request:
- `pnpm all` formats, builds, updates the translation files and tests in one go.
  - Every test must pass.
- If any [`_platform`](./src/_platform) module has been modified, its manual tests must be performed again carefully.
- The changes have to be documented as a new version in [`CHANGELOG.md`](./CHANGELOG.md).
  - The version number has to be modified in [`files/auto-dark-light@gihaume/metadata.json`](./files/auto-dark-light@gihaume/metadata.json) accordingly.
  - Right after opening the pull request, a follow-up commit has to link it in the version heading.

## 7. Dependencies

### 7.1. npm packages

The versions are defined in [`package.json`](./package.json). They are carefully updated manually. This can be assisted using the Dependi VS Code extension.

Most versions are pinned to a specific value and not meant to be updatable automatically with such flags as `^`, especially non typing-only dependencies.

Runtime dependencies (`dependencies` in [`package.json`](./package.json)) are bundled into `_applet.js` by Rollup on each build, as configured in [`rollup.config.ts`](./rollup.config.ts).

Some dependencies are patched, as listed in `patchedDependencies` of [`pnpm-workspace.yaml`](./pnpm-workspace.yaml), with their diffs in [`patches/`](./patches). A patch only applies to an exact version, so bumping requires porting it to the new version with `pnpm patch` and `pnpm patch-commit`.

### 7.2. Node.js

Its version and executable are fully managed by pnpm, as set in [`package.json`](./package.json). The chosen version is the most current LTS stated on the [Node.js website](https://nodejs.org). It can be updated automatically with `pnpm update:node`.

### 7.3. tzdata

[`scripts/generate timezone_location database.py`](./scripts/generate%20timezone_location%20database.py) derives the timezone locations database from your system's tzdata, which may change over time. To update it, the script must be run on a system running the latest Linux Mint version distributed as stable.

## 8. Type checking for Python GTK widgets

### 8.1. Installation

- Create virtual environment:
  ```shell
  python -m venv .venv --system-site-packages
  ```
- Install dependencies:
  ```shell
  ./.venv/bin/pip install -r requirements.txt
  ```

### 8.2. Setting up in VS Code

- Install the `ms-python.python` extension.
- Select the Python interpreter from the `.venv` folder:
  - Launch the Command Palette with `Ctrl`+`Shift`+`P`
  - Select `Python: Select Interpreter`
  - Select the one from the `.venv` folder.
