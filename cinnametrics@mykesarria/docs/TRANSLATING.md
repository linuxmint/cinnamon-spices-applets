# Translating CinnaMetrics

CinnaMetrics uses standard GNU Gettext with the applet UUID as the text domain. English is the canonical source language; translations live in `files/cinnametrics@mykesarria/po/`.

## Local workflow

1. Run `npm run i18n:pot` after adding/changing user-visible source strings.
2. Create or update `files/cinnametrics@mykesarria/po/<locale>.po` from `cinnametrics@mykesarria.pot`.
3. Keep placeholders such as `%s` and `%d` unchanged in every translation.
4. Use Gettext plural entries (`msgid_plural` / `msgstr[n]`) instead of concatenating translated count fragments.
5. Run `npm run i18n:check` to catch missing/stale strings and placeholder errors.
6. Run `npm run i18n:compile` to build `locale/<locale>/LC_MESSAGES/cinnametrics@mykesarria.mo`.
7. For a manual installation (source tree or applet ZIP), run the applet's `tools/install-translations.sh` (included in the project source and applet ZIP, not in the Spices package, where Cinnamon installs the catalogs) after building so the applet and Cinnamon Settings use the UUID catalog under `~/.local/share/locale`. Close and reopen settings, and reload Cinnamon after updating translations.
8. Run `npm run i18n:audit` (also part of `i18n:check`) to reject visible labels that bypass Gettext.

## Cinnamon Spices

The repository structure intentionally keeps standard `.pot`/`.po` catalogs so the official Cinnamon Spices translation workflow can be used when the applet is submitted. The project helper is a deterministic local/CI companion; it does not replace community Gettext tooling. Submit only PO/POT sources to Spices; the Spices ZIP excludes compiled MO files. The runtime uses the stable public UUID domain.

## What should not be translated

Hardware/kernel identifiers remain raw data: interface names (`eno1`), device nodes (`/dev/sda3`), drivers (`i915`), PCI addresses, filesystem names and sensor labels supplied by the driver. User-interface concepts, actions, explanatory labels and state messages are translatable.
