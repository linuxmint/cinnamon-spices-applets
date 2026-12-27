# Tłumaczenia apletu Control Center (`control-center@iwona`)

Autor apletu: Iwona Czyżewska.

Napisy źródłowe w kodzie są po angielsku. W tym katalogu:

- `control-center@iwona.pot` – szablon z wszystkimi napisami (42 pozycje: aplet i okno ustawień),
- `<język>.po` – tłumaczenia (nazwy plików jak w Cinnamonie, np. `pl.po`, `pt_BR.po`, `zh_CN.po`, `sr@latin.po`),
- `install-translations.sh` – kompiluje pliki `.po` do `.mo` i instaluje je w `~/.local/share/locale`.

## Instalacja tłumaczeń

```bash
sudo apt install gettext        # jednorazowo: program msgfmt
bash install-translations.sh    # w katalogu po/
```

Następnie przeładuj Cinnamona (Alt+F2, wpisz `r`, Enter). Aplet sam wykryje język z ustawień systemowych. Można też użyć standardowego narzędzia Cinnamona: `cinnamon-xlet-makepot -i <katalog apletu>`.

Bez instalacji plików `.mo` aplet korzysta zapasowo z `translations.json` (te same tłumaczenia).

## Stan tłumaczeń

- **43 języków** ma kompletne tłumaczenia wykonane automatycznie. Nie były sprawdzane przez osoby natywne, więc poprawki są mile widziane.
- **50 języków** to puste szablony: wszystkie wpisy `msgstr` są puste, więc aplet używa dla nich angielskich napisów. Uzupełnij je w pliku `.po` (np. w programie Poedit) i ponownie uruchom `install-translations.sh`.

| Kod | Język | Stan |
|---|---|---|
| `af` | Afrikaans | szablon – do uzupełnienia |
| `sq` | Albanian | szablon – do uzupełnienia |
| `am` | Amharic | szablon – do uzupełnienia |
| `ar` | Arabic | przetłumaczony (automatycznie) |
| `hy` | Armenian | szablon – do uzupełnienia |
| `ast` | Asturian | szablon – do uzupełnienia |
| `az` | Azerbaijani | szablon – do uzupełnienia |
| `eu` | Basque | przetłumaczony (automatycznie) |
| `be` | Belarusian | szablon – do uzupełnienia |
| `be@latin` | Belarusian (Latin) | szablon – do uzupełnienia |
| `bn` | Bengali | szablon – do uzupełnienia |
| `bs` | Bosnian | szablon – do uzupełnienia |
| `br` | Breton | szablon – do uzupełnienia |
| `bg` | Bulgarian | przetłumaczony (automatycznie) |
| `my` | Burmese | szablon – do uzupełnienia |
| `ca` | Catalan | przetłumaczony (automatycznie) |
| `ckb` | Central Kurdish | szablon – do uzupełnienia |
| `zh_HK` | Chinese (Hong Kong) | przetłumaczony (automatycznie) |
| `zh_CN` | Chinese (Simplified) | przetłumaczony (automatycznie) |
| `zh_TW` | Chinese (Traditional) | przetłumaczony (automatycznie) |
| `hr` | Croatian | przetłumaczony (automatycznie) |
| `cs` | Czech | przetłumaczony (automatycznie) |
| `da` | Danish | przetłumaczony (automatycznie) |
| `nl` | Dutch | przetłumaczony (automatycznie) |
| `eo` | Esperanto | szablon – do uzupełnienia |
| `et` | Estonian | przetłumaczony (automatycznie) |
| `fo` | Faroese | szablon – do uzupełnienia |
| `fil` | Filipino | szablon – do uzupełnienia |
| `fi` | Finnish | przetłumaczony (automatycznie) |
| `fr` | French | przetłumaczony (automatycznie) |
| `gl` | Galician | przetłumaczony (automatycznie) |
| `ka` | Georgian | szablon – do uzupełnienia |
| `de` | German | przetłumaczony (automatycznie) |
| `el` | Greek | przetłumaczony (automatycznie) |
| `gu` | Gujarati | szablon – do uzupełnienia |
| `he` | Hebrew | przetłumaczony (automatycznie) |
| `hi` | Hindi | przetłumaczony (automatycznie) |
| `hu` | Hungarian | przetłumaczony (automatycznie) |
| `is` | Icelandic | szablon – do uzupełnienia |
| `id` | Indonesian | przetłumaczony (automatycznie) |
| `ia` | Interlingua | szablon – do uzupełnienia |
| `ga` | Irish | szablon – do uzupełnienia |
| `it` | Italian | przetłumaczony (automatycznie) |
| `ja` | Japanese | przetłumaczony (automatycznie) |
| `kab` | Kabyle | szablon – do uzupełnienia |
| `kn` | Kannada | szablon – do uzupełnienia |
| `kk` | Kazakh | szablon – do uzupełnienia |
| `km` | Khmer | szablon – do uzupełnienia |
| `ko` | Korean | przetłumaczony (automatycznie) |
| `ku` | Kurdish | szablon – do uzupełnienia |
| `ky` | Kyrgyz | szablon – do uzupełnienia |
| `lv` | Latvian | przetłumaczony (automatycznie) |
| `lt` | Lithuanian | przetłumaczony (automatycznie) |
| `mk` | Macedonian | szablon – do uzupełnienia |
| `mg` | Malagasy | szablon – do uzupełnienia |
| `ms` | Malay | szablon – do uzupełnienia |
| `ml` | Malayalam | szablon – do uzupełnienia |
| `mr` | Marathi | szablon – do uzupełnienia |
| `mn` | Mongolian | szablon – do uzupełnienia |
| `ne` | Nepali | szablon – do uzupełnienia |
| `nb` | Norwegian Bokmål | przetłumaczony (automatycznie) |
| `nn` | Norwegian Nynorsk | szablon – do uzupełnienia |
| `oc` | Occitan | szablon – do uzupełnienia |
| `ps` | Pashto | szablon – do uzupełnienia |
| `fa` | Persian | przetłumaczony (automatycznie) |
| `pl` | Polish | przetłumaczony (automatycznie) |
| `pt_BR` | Portuguese (Brazil) | przetłumaczony (automatycznie) |
| `pt` | Portuguese (Portugal) | przetłumaczony (automatycznie) |
| `pa` | Punjabi | szablon – do uzupełnienia |
| `ro` | Romanian | przetłumaczony (automatycznie) |
| `ru` | Russian | przetłumaczony (automatycznie) |
| `gd` | Scottish Gaelic | szablon – do uzupełnienia |
| `sr` | Serbian | przetłumaczony (automatycznie) |
| `sr@latin` | Serbian (Latin) | przetłumaczony (automatycznie) |
| `si` | Sinhala | szablon – do uzupełnienia |
| `sk` | Slovak | przetłumaczony (automatycznie) |
| `sl` | Slovenian | przetłumaczony (automatycznie) |
| `so` | Somali | szablon – do uzupełnienia |
| `es` | Spanish | przetłumaczony (automatycznie) |
| `sw` | Swahili | szablon – do uzupełnienia |
| `sv` | Swedish | przetłumaczony (automatycznie) |
| `tg` | Tajik | szablon – do uzupełnienia |
| `ta` | Tamil | szablon – do uzupełnienia |
| `te` | Telugu | szablon – do uzupełnienia |
| `th` | Thai | przetłumaczony (automatycznie) |
| `tr` | Turkish | przetłumaczony (automatycznie) |
| `uk` | Ukrainian | przetłumaczony (automatycznie) |
| `ur` | Urdu | szablon – do uzupełnienia |
| `ug` | Uyghur | szablon – do uzupełnienia |
| `uz` | Uzbek | szablon – do uzupełnienia |
| `vi` | Vietnamese | przetłumaczony (automatycznie) |
| `cy` | Welsh | szablon – do uzupełnienia |
| `fy` | Western Frisian | szablon – do uzupełnienia |

Języki angielskie (`en`, `en_GB`, `en_AU`, `en_CA`) nie mają osobnych plików, bo napisy źródłowe są po angielsku.
